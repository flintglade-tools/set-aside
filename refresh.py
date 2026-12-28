"""Rebuilds docs/waiting.json (projects with money waiting on Drips) and docs/coins.txt (account numbers with coin fees waiting).

Nothing here needs a key. Lookups on the page are live; these files are the list and the coin index.
"""
import base64, collections, concurrent.futures as cf, datetime, json, struct, sys, time, urllib.request

CHAINS = {"MAINNET": "ethereum", "OPTIMISM": "optimism", "FILECOIN": "filecoin", "METIS": "metis"}
# Maintainers who answered an earlier notice with a no. They stay out of the list; anyone can still look a project up.
DECLINED = {"pallets/flask", "nayafia/lemonade-stand", "stainless-steel/sqlite", "crossbeam-rs/crossbeam", "ethereumjs/ethereumjs-monorepo"}
MONEY = "withdrawableBalances{tokenAddress splittableAmount collectableAmount receivableAmount}"
WHO = ("support{__typename ... on DripListSupport{dripList{name}} ... on ProjectSupport{project{source{url}}}"
       " ... on EcosystemSupport{ecosystemMainAccount{name}}}")


def post(url, body, wait=170):
    req = urllib.request.Request(url, json.dumps(body).encode(), {"content-type": "application/json", "user-agent": "set-aside/0.1"})
    return json.load(urllib.request.urlopen(req, timeout=wait))


def drips(query):
    for n in range(3):
        try:
            return post("https://gql-api.drips.network/", {"query": query}).get("data") or {}
        except Exception as e:
            print("drips:", e, file=sys.stderr)
            time.sleep(5 * (n + 1))
    return {}


def mainnet_urls():
    """The full mainnet list fails on a broken row, so collect every project named by a drip list or by a claimed project."""
    dep, urls = "... on ProjectReceiver{project{source{url}}}", set()
    for l in drips("{dripLists(chains:[MAINNET],limit:500){splits{%s}}}" % dep).get("dripLists") or []:
        urls |= {s["project"]["source"]["url"] for s in l["splits"] if s.get("project")}
    q = "{projects(chains:[MAINNET],limit:1000,where:{verificationStatus:Claimed}){chainData{... on ClaimedProjectData{splits{dependencies{%s}}}}}}"
    for p in drips(q % dep).get("projects") or []:
        for c in p["chainData"]:
            urls |= {s["project"]["source"]["url"] for s in (c.get("splits") or {}).get("dependencies", []) if s.get("project")}
    for p in drips("{projects(chains:[MAINNET],limit:81,where:{verificationStatus:Unclaimed}){source{url}}}").get("projects") or []:
        urls.add(p["source"]["url"])
    return urls


def balances():
    rows = []
    for chain in ("OPTIMISM", "FILECOIN", "METIS"):
        q = "{projects(chains:[%s],limit:1000,where:{verificationStatus:Unclaimed}){source{url} chainData{... on UnClaimedProjectData{%s}}}}"
        for p in drips(q % (chain, MONEY)).get("projects") or []:
            rows += [(p["source"]["url"], chain, b) for c in p["chainData"] for b in c.get("withdrawableBalances") or []]

    def one(url):
        p = drips('{projectByUrl(url:"%s",chains:[MAINNET]){chainData{... on UnClaimedProjectData{%s}}}}' % (url, MONEY)).get("projectByUrl")
        return [(url, "MAINNET", b) for c in (p or {}).get("chainData", []) for b in c.get("withdrawableBalances") or []]
    with cf.ThreadPoolExecutor(4) as pool:
        for got in pool.map(one, sorted(mainnet_urls())):
            rows += got
    return [(u, c, b["tokenAddress"].lower(), sum(int(b[k]) for k in ("splittableAmount", "collectableAmount", "receivableAmount"))) for u, c, b in rows]


def prices(tokens):
    out, tokens = {}, sorted(tokens)
    for i in range(0, len(tokens), 40):
        url = "https://coins.llama.fi/prices/current/" + ",".join(tokens[i:i + 40])
        req = urllib.request.Request(url, headers={"user-agent": "set-aside/0.1"})
        out |= {k.lower(): v for k, v in json.load(urllib.request.urlopen(req, timeout=60))["coins"].items()}
    return out


def funders(url, chains):
    names = collections.Counter()
    for chain in chains:
        p = drips('{projectByUrl(url:"%s",chains:[%s]){chainData{... on UnClaimedProjectData{%s}}}}' % (url, chain, WHO)).get("projectByUrl")
        for c in (p or {}).get("chainData", []):
            for s in c.get("support") or []:
                n = (s.get("dripList") or s.get("ecosystemMainAccount") or {}).get("name") or ((s.get("project") or {}).get("source") or {}).get("url", "").replace("https://github.com/", "")
                names[n or "a direct donation"] += 1
    return [n for n, _ in names.most_common(3)]


def waiting():
    rows = balances()
    price = prices({f"{CHAINS[c]}:{t}" for _, c, t, _ in rows})
    usd, on = collections.Counter(), collections.defaultdict(set)
    for u, c, t, raw in rows:
        p = price.get(f"{CHAINS[c]}:{t}")
        if p and "decimals" in p and raw:
            usd[u] += raw / 10 ** p["decimals"] * p["price"]
            on[u].add(c)
    top = [(u, v) for u, v in usd.most_common() if v >= 1]
    if sum(usd.values()) < 10000:
        sys.exit("The total fell too far to be real. Keeping the old list.")
    show = [(u, v) for u, v in top if u.replace("https://github.com/", "") not in DECLINED]
    return {"date": datetime.date.today().isoformat(), "projects": len(show), "usd": round(sum(v for _, v in show)),
            "list": [{"repo": u.replace("https://github.com/", ""), "usd": round(v), "from": funders(u, on[u]) if v >= 100 else []} for u, v in show]}


def coins():
    """pump.fun keeps each account's share at an address of its own. Platform 2 is GitHub; the account is a number, never a name."""
    body = {"jsonrpc": "2.0", "id": 1, "method": "getProgramAccounts", "params": ["pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ", {
        "encoding": "base64", "filters": [{"memcmp": {"offset": 0, "bytes": base64.b64encode(bytes([139, 96, 53, 17, 42, 169, 206, 150])).decode(), "encoding": "base64"}}]}]}
    out = {}
    for a in post("https://api.mainnet-beta.solana.com", body)["result"]:
        d = base64.b64decode(a["account"]["data"][0])
        n = struct.unpack_from("<I", d, 10)[0]
        user, platform = d[14:14 + n].decode(), d[14 + n]
        # An account of this size must keep a deposit; only what is above it can be claimed.
        sol = (a["account"]["lamports"] - (len(d) + 128) * 6960) / 1e9
        if platform == 2 and user.isdigit() and sol >= 0.02:
            out[int(user)] = round(sol, 2)
    if len(out) < 1000:
        sys.exit("Too few accounts came back. Keeping the old index.")
    return "\n".join(f"{u} {s}" for u, s in sorted(out.items())) + "\n"


if __name__ == "__main__":
    data = waiting()
    json.dump(data, open("docs/waiting.json", "w"), indent=0)
    print(data["projects"], "projects,", data["usd"], "dollars")
    try:
        text = coins()
        open("docs/coins.txt", "w").write(text)
        print(text.count("\n"), "accounts with coin fees")
    except Exception as e:
        print("coin index kept as it was:", e)
