const $ = (id) => document.getElementById(id)
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e }
const usd = (n) => '$' + (n >= 100 ? Math.round(n) : Math.round(n * 100) / 100).toLocaleString('en-US')
const json = async (url, opts) => { const r = await fetch(url, opts); if (!r.ok) throw Object.assign(new Error(url), { status: r.status }); return r.json() }

const CHAIN = { MAINNET: 'ethereum', OPTIMISM: 'optimism', FILECOIN: 'filecoin', METIS: 'metis' }
async function onDrips(repo) {
  const url = `https://github.com/${repo}`
  const ask = (chain) => json('https://gql-api.drips.network/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
    query: 'query($u:String!,$c:[SupportedChain!]){projectByUrl(url:$u,chains:$c){chainData{__typename ... on UnClaimedProjectData{withdrawableBalances{tokenAddress splittableAmount collectableAmount receivableAmount} support{__typename ... on DripListSupport{dripList{name}} ... on ProjectSupport{project{source{url}}} ... on EcosystemSupport{ecosystemMainAccount{name}}}}}}}',
    variables: { u: url, c: [chain] } }) }).then((d) => { if (!d.data) throw new Error('drips'); return [chain, d.data.projectByUrl] })
  const got = await Promise.all(Object.keys(CHAIN).map(ask)), held = [], from = new Set()
  let claimed = false
  for (const [chain, p] of got) for (const c of p?.chainData || []) {
    if (c.__typename === 'ClaimedProjectData') claimed = true
    for (const b of c.withdrawableBalances || []) {
      const raw = Number(BigInt(b.splittableAmount) + BigInt(b.collectableAmount) + BigInt(b.receivableAmount))
      if (raw) held.push([`${CHAIN[chain]}:${b.tokenAddress.toLowerCase()}`, raw])
    }
    for (const s of c.support || []) { const n = s.dripList?.name || s.ecosystemMainAccount?.name || s.project?.source.url.replace('https://github.com/', ''); if (n) from.add(n) }
  }
  if (!held.length) return { claimed, usd: 0 }
  const { coins } = await json('https://coins.llama.fi/prices/current/' + held.map((h) => h[0]).join(','))
  const price = Object.fromEntries(Object.entries(coins).map(([k, v]) => [k.toLowerCase(), v]))
  return { claimed, from: [...from], usd: held.reduce((n, [k, raw]) => n + (price[k]?.decimals != null ? (raw / 10 ** price[k].decimals) * price[k].price : 0), 0) }
}

const answer = (figure, title, ...body) => el('div', { className: 'answer' }, el('b', { textContent: figure, className: /^\$|SOL$/.test(figure) ? '' : 'none' }), el('div', {}, el('h3', { textContent: title }), ...body))
const p = (...kids) => el('p', {}, ...kids)
const a = (href, text) => el('a', { href, textContent: text })

async function look(raw) {
  const [owner, name] = raw.trim().replace(/^(https?:\/\/)?(www\.)?github\.com\//i, '').replace(/^@/, '').replace(/\.git$/, '').split(/[/?#\s]/)
  const out = $('answers'); out.replaceChildren()
  if (!/^[a-z0-9-]+$/i.test(owner || '') || (name && !/^[\w.-]+$/.test(name))) return ($('note').textContent = 'That doesn’t look like a GitHub repository or account.')
  $('note').textContent = 'Looking…'
  const jobs = []
  if (name) {
    const repo = `${owner}/${name}`, page = `https://www.drips.network/app/projects/github/${repo}`
    jobs.push(onDrips(repo).then((d) =>
      d.usd >= 0.01 ? answer(usd(d.usd), 'waiting on Drips', p(d.from?.length ? `Set aside through ${d.from.slice(0, 4).join(', ')}${d.from.length > 4 ? ' and others' : ''}.` : 'Set aside by direct donation.'), p(a(page, 'See it and claim it on Drips')))
        : answer(d.claimed ? 'Claimed' : 'Nothing', 'waiting on Drips', p(d.claimed ? 'Somebody with access to the repository has already claimed it there.' : 'If the repository was renamed or moved, look up its old name too.')))
      .catch(() => answer('No answer', 'from Drips just now', p(a(page, 'Look on Drips itself')))))
    jobs.push(json(`https://funds.ecosyste.ms/api/v1/projects/lookup?url=https://github.com/${repo}`).then((d) =>
      d.funding_links?.length ? answer('Payable', 'by Ecosyste.ms Funds', p('It knows how to pay you: ', a(d.preferred_funding_link || d.funding_links[0], (d.preferred_funding_link || d.funding_links[0]).replace('https://', '')), '.'))
        : answer('Not payable', 'by Ecosyste.ms Funds', p('It tracks your project and found no funding link, so if a fund picks you the share goes to others. Add a ', a('https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/displaying-a-sponsor-button-in-your-repository', 'FUNDING.yml'), ' file with GitHub Sponsors or Open Collective in it.')))
      .catch((e) => (e.status === 404 ? answer('Not listed', 'by Ecosyste.ms Funds', p('Its funds cover packages many others depend on.')) : null)))
  }
  jobs.push(json(`https://api.github.com/users/${owner}`).then(async (u) => {
    const line = (await (await fetch('coins.txt')).text()).split('\n').find((l) => l.startsWith(u.id + ' '))
    if (!line) return answer('Nothing', 'in coin fees', p(`No coin on pump.fun sends fees worth noting to ${u.login}.`))
    const org = u.type === 'Organization'
    return answer(`${line.split(' ')[1]} SOL`, `in coin fees for ${u.login}`, p('A stranger launched a coin and pointed its fees here. ', org ? 'For an organization, pump.fun asks a public member to sign in with GitHub, and some have found it doesn’t work.' : 'Only this account can collect them, by signing in with GitHub at pump.fun.'), p('Collecting can look like backing the coin, and it may be taxed.'))
  }).catch((e) => (e.status === 404 ? answer('No such account', 'on GitHub', p('Check the spelling.')) : null)))
  out.replaceChildren(...(await Promise.all(jobs)).filter(Boolean))
  $('note').textContent = `Looked up ${name ? `${owner}/${name}` : owner} just now.`
}
$('look').addEventListener('submit', (e) => { e.preventDefault(); const v = $('repo').value.trim(); history.replaceState(null, '', '?repo=' + encodeURIComponent(v)); look(v) })
const asked = new URLSearchParams(location.search).get('repo')
if (asked) { $('repo').value = asked; look(asked) }

json('waiting.json').then((d) => {
  $('total').textContent = `${usd(d.usd)} waiting for ${d.projects} projects`
  const show = (n) => $('rows').replaceChildren(...d.list.slice(0, n).map((x) => el('li', {}, el('span', { textContent: usd(x.usd) }), a(`https://www.drips.network/app/projects/github/${x.repo}`, x.repo), el('small', { textContent: x.from.length ? 'from ' + x.from.join(', ') : '' }))))
  show(20)
  const b = el('button', { className: 'btn', type: 'button', textContent: `Show all ${d.list.length}` })
  b.onclick = () => { show(d.list.length); b.remove() }
  $('more').append(b)
})
