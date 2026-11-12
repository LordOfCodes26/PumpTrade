// The website's two pages: the login form and the app (one page, tabs, polls the JSON API).

const STYLE = /* css */ `
:root{--bg:#0b0d12;--bg2:#10131a;--card:#141821;--card2:#1a1f2b;--ink:#e9ecf2;--mute:#8a93a6;--faint:#5c6577;--line:#232937;--line2:#2c3344;
--up:#22c55e;--up-bg:#22c55e1a;--down:#f04f5a;--down-bg:#f04f5a1f;--warn:#f5a524;--warn-bg:#f5a5241f;--accent:#8b7cff;--accent2:#5ad1ff;--accent-bg:#8b7cff22;
--shadow:0 1px 0 #ffffff08 inset,0 8px 30px #00000059;color-scheme:dark}
@media (prefers-color-scheme:light){:root{--bg:#f3f4f8;--bg2:#eceef4;--card:#fff;--card2:#f6f7fb;--ink:#141821;--mute:#5d6678;--faint:#9aa2b2;--line:#e3e6ee;--line2:#d6dae4;
--up:#0f9d58;--up-bg:#0f9d5814;--down:#d93a45;--down-bg:#d93a4514;--warn:#b7791f;--warn-bg:#b7791f17;--accent:#5b4ee6;--accent2:#0b8bd1;--accent-bg:#5b4ee614;
--shadow:0 1px 2px #0000000d,0 6px 20px #0000000a;color-scheme:light}}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;-webkit-font-smoothing:antialiased}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
button,input,textarea,select{font:inherit;color:inherit}
.num{font-variant-numeric:tabular-nums}.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
.mute{color:var(--mute)}.faint{color:var(--faint)}.up{color:var(--up)}.down{color:var(--down)}.warnc{color:var(--warn)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:34px;padding:0 14px;border-radius:9px;border:1px solid var(--line2);background:var(--card2);color:var(--ink);cursor:pointer;text-decoration:none!important;white-space:nowrap;font-weight:500;transition:background .15s,border-color .15s,transform .05s}
.btn:hover{border-color:var(--faint)}.btn:active{transform:translateY(1px)}
.btn.primary{background:linear-gradient(135deg,var(--accent),#6a5cff);border-color:transparent;color:#fff}
.btn.sell{background:var(--down);border-color:transparent;color:#fff;font-weight:650;letter-spacing:.2px;box-shadow:0 4px 14px var(--down-bg)}.btn.sell:hover{filter:brightness(1.08)}
.btn.ghost{background:transparent;border-color:transparent;color:var(--mute);padding:0 10px}.btn.ghost:hover{background:var(--card2);color:var(--ink)}
.btn.sm{height:28px;padding:0 10px;font-size:12px;border-radius:8px}
input,textarea,select{width:100%;background:var(--bg2);border:1px solid var(--line2);border-radius:10px;padding:10px 12px;outline:none;transition:border-color .15s,box-shadow .15s}
input:focus,textarea:focus,select:focus{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-bg)}
textarea{min-height:96px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px 18px;box-shadow:var(--shadow)}
.logo{width:28px;height:28px;flex:none;display:block}
.pill{display:inline-flex;align-items:center;gap:5px;border-radius:999px;padding:2px 9px;font-size:12px;font-weight:500;background:var(--card2);color:var(--mute);border:1px solid var(--line);margin:2px 5px 2px 0;white-space:nowrap}
.pill.high{background:var(--down-bg);color:var(--down);border-color:transparent;font-weight:600}
.pill.warn{background:var(--warn-bg);color:var(--warn);border-color:transparent}
.pill.ok{background:var(--up-bg);color:var(--up);border-color:transparent}
.pill.high::before,.pill.warn::before,.pill.ok::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
`;

export const LOGIN = (msg: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="manifest" href="/manifest.webmanifest"><title>PumpBot Desk</title><style>${STYLE}
body{min-height:100vh;display:grid;place-items:center;padding:16px;background:radial-gradient(1200px 600px at 20% -10%,var(--accent-bg),transparent 60%),radial-gradient(900px 500px at 110% 110%,#5ad1ff14,transparent 60%),var(--bg)}
main{width:100%;max-width:380px;padding:28px}form{display:grid;gap:12px}
.brand{display:flex;align-items:center;gap:10px;margin-bottom:6px}.brand b{font-size:18px}
.btn{height:42px}
</style></head><body><main class="card"><form method="post" action="/login">
<div class="brand"><img class="logo" src="/favicon.svg" alt=""><b>PumpBot Desk</b></div>
<p class="mute" style="margin:0 0 8px">Private trading desk. Log in to continue.</p>
${msg ? `<p class="pill high" style="margin:0 0 4px;justify-self:start">${msg}</p>` : ""}
<input name="user" placeholder="Name" autocomplete="username" required autofocus>
<input name="password" type="password" placeholder="Password" autocomplete="current-password" required>
<button class="btn primary" type="submit">Log in</button></form></main></body></html>`;

export const APP = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#0b0d12"><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="manifest" href="/manifest.webmanifest"><title>PumpBot Desk</title><style>${STYLE}
header{position:sticky;top:0;z-index:5;background:color-mix(in srgb,var(--bg) 82%,transparent);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border-bottom:1px solid var(--line)}
.bar{max-width:1280px;margin:0 auto;padding:10px 16px;display:flex;gap:14px;align-items:center;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:15px}
.live{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--mute);font-weight:500}
.live i{width:7px;height:7px;border-radius:50%;background:var(--up);box-shadow:0 0 0 0 var(--up);animation:pulse 2s infinite}
.live.off i{background:var(--down);animation:none}
@keyframes pulse{0%{box-shadow:0 0 0 0 #22c55e66}70%{box-shadow:0 0 0 7px #22c55e00}100%{box-shadow:0 0 0 0 #22c55e00}}
nav{display:flex;gap:2px;background:var(--bg2);border:1px solid var(--line);border-radius:11px;padding:3px;overflow-x:auto;scrollbar-width:none}
nav::-webkit-scrollbar{display:none}
nav button{border:0;background:none;height:30px;padding:0 12px;border-radius:8px;cursor:pointer;color:var(--mute);font-weight:500;white-space:nowrap}
nav button:hover{color:var(--ink)}nav button.on{background:var(--card);color:var(--ink);box-shadow:0 1px 3px #0000002e}
.right{margin-left:auto;display:flex;gap:6px;align-items:center}
.avatar{width:30px;height:30px;border-radius:50%;background:var(--accent-bg);color:var(--accent);display:grid;place-items:center;font-weight:700;font-size:13px;text-transform:uppercase}
@media (max-width:720px){.bar{gap:10px}nav{order:3;width:100%}.right .who,.live span,#sound span{display:none}.right .btn.ghost{padding:0 8px}}
main{max-width:1280px;margin:0 auto;padding:18px 16px 40px}
section,#wal,#botv{display:grid;grid-template-columns:minmax(0,1fr);gap:16px}
h2{font-size:14px;font-weight:650;margin:0;letter-spacing:.1px}
.head{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px}
.kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}
@media (max-width:900px){.kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}
.kpi{padding:14px 16px}.kpi .k{font-size:12px;color:var(--mute);font-weight:500}.kpi .v{font-size:24px;font-weight:700;letter-spacing:-.4px;margin-top:2px}.kpi .s{font-size:12px;color:var(--mute);margin-top:2px}
@media (max-width:520px){.kpi .v{font-size:19px}}
.layout{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:16px;align-items:start}
@media (max-width:1050px){.layout{grid-template-columns:1fr}}
.side{position:sticky;top:76px;max-height:calc(100vh - 96px);display:flex;flex-direction:column}
@media (max-width:1050px){.side{position:static;max-height:none}}
.pos{position:relative;display:grid;grid-template-columns:minmax(150px,1.5fr) minmax(80px,.8fr) minmax(80px,.8fr) minmax(130px,1.3fr) auto;gap:12px;align-items:center;padding:14px 14px 12px 18px;border:1px solid var(--line);border-radius:12px;background:var(--card2);margin-top:10px;overflow:hidden}
.pos::before{content:"";position:absolute;left:0;top:0;bottom:0;width:4px;background:var(--up)}
.pos.warn::before{background:var(--warn)}.pos.hot::before{background:var(--down)}.pos.hot{border-color:color-mix(in srgb,var(--down) 45%,var(--line))}
.tok{display:flex;gap:10px;align-items:center;min-width:0}
.ava{width:36px;height:36px;border-radius:10px;display:grid;place-items:center;font-weight:700;font-size:13px;color:#fff;flex:none}
.tok .t{min-width:0}.tok b{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.tok .sub{font-size:12px;color:var(--mute);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.copy{border:0;background:none;color:var(--faint);cursor:pointer;padding:0 2px;font-size:12px}.copy:hover{color:var(--ink)}
.m .k{font-size:11px;color:var(--faint);text-transform:uppercase;letter-spacing:.5px;font-weight:600}.m .v{font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}
.acts{display:flex;gap:6px;justify-content:flex-end;align-items:center}
.tradeset{border:1px solid var(--line2);border-radius:12px;padding:14px}
.autoset{border-top:1px solid var(--line);margin-top:16px;padding-top:14px;display:grid;gap:10px}
label.chk{display:flex!important;gap:8px;align-items:center;font-weight:500}label.chk input{width:auto;height:auto}
.al.ok i{background:var(--up)}
.switch{display:inline-flex!important;margin:0 0 0 auto!important;cursor:pointer;position:relative}.switch input{position:absolute;opacity:0;width:0;height:0}
.switch i{width:44px;height:24px;border-radius:12px;background:var(--line2);position:relative;transition:background .15s}
.switch i:after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;transition:left .15s}
.switch input:checked+i{background:var(--up)}.switch input:checked+i:after{left:23px}.switch input:disabled+i{opacity:.4;cursor:not-allowed}
.switch input:focus-visible+i{outline:2px solid var(--accent);outline-offset:2px}
.tq{display:grid;grid-template-columns:auto 1fr;gap:6px 14px;margin:14px 0;font-size:14px}.tq .k{color:var(--mute)}
.buyrow{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:14px}.buyrow input{width:110px}
.hbtns{display:flex;gap:8px;flex-wrap:wrap;margin-left:auto}
.buyform{display:grid;gap:12px;margin-top:12px}.buyform label{display:grid;gap:5px;font-size:12.5px;color:var(--mute)}.buyform input{width:100%}
.buyform .chips{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.pos .acts .buymore{color:var(--up)}
.sig{grid-column:1/-1;display:flex;flex-wrap:wrap;align-items:center;padding-top:8px;border-top:1px dashed var(--line)}
@media (max-width:820px){.pos{grid-template-columns:repeat(2,minmax(0,1fr))}.tok,.pos .st{grid-column:1/-1}.acts{grid-column:1/-1;justify-content:stretch}.acts .sell{flex:1}}
.pos .st .pill{margin:0}.pos .pnlv{font-size:16px}.pos .pnlv small{font-size:12px;font-weight:500;margin-left:4px;opacity:.85}
.pos>details{grid-column:1/-1;margin:0;border-top:1px dashed var(--line)}.pos>details summary{padding:6px 2px 0;font-size:12px;color:var(--mute)}
.pos .more{display:grid;gap:8px;padding:8px 0 2px;font-size:12.5px;color:var(--mute)}.pos .more b{color:var(--ink);font-weight:600}.pos .more .cmp{gap:6px 18px}
.dust{margin-top:12px;font-size:12px;color:var(--mute)}
.empty{text-align:center;padding:34px 16px;color:var(--mute)}.empty b{display:block;color:var(--ink);font-size:15px;margin-bottom:4px}
.feed{overflow-y:auto;margin:0 -18px -16px;padding:0 18px 12px}
.al{display:grid;grid-template-columns:10px 1fr;gap:10px;padding:10px 0;border-top:1px solid var(--line)}.al:first-child{border-top:0}
.al i{width:8px;height:8px;border-radius:50%;margin-top:6px;background:var(--warn)}.al.high i{background:var(--down);box-shadow:0 0 0 3px var(--down-bg)}
.al .meta{font-size:12px;color:var(--faint)}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{text-align:left;padding:9px 10px;border-top:1px solid var(--line);white-space:nowrap}
th{color:var(--faint);font-weight:600;font-size:11px;text-transform:uppercase;letter-spacing:.5px;border-top:0}
tbody tr:hover td{background:var(--card2)}td.r,th.r{text-align:right}
.scroll{overflow-x:auto;margin:0 -18px;padding:0 18px}
.side-b,.side-s{display:inline-block;font-size:11px;font-weight:700;padding:2px 7px;border-radius:6px;text-transform:uppercase;letter-spacing:.4px}
.side-b{background:var(--up-bg);color:var(--up)}.side-s{background:var(--down-bg);color:var(--down)}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.stat{background:var(--card2);border:1px solid var(--line);border-radius:10px;padding:10px 12px}.stat .k{font-size:11px;color:var(--faint);text-transform:uppercase;letter-spacing:.5px;font-weight:600}.stat .v{font-weight:650;font-variant-numeric:tabular-nums;margin-top:2px}
.cl{margin:-4px 0 12px}.cl .pill{cursor:help}
.verdict{display:flex;gap:12px;align-items:center;padding:12px 14px;border-radius:12px;margin:12px 0;font-weight:600}
.verdict.high{background:var(--down-bg);color:var(--down)}.verdict.warn{background:var(--warn-bg);color:var(--warn)}.verdict.ok{background:var(--up-bg);color:var(--up)}
.search{display:flex;gap:8px}.search input{height:44px;font-size:15px}.search .btn{height:44px;padding:0 20px}
.strat{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px}
.strat .card{padding:14px 16px}.bar2{height:6px;border-radius:99px;background:var(--bg2);overflow:hidden;margin-top:10px}.bar2 i{display:block;height:100%;border-radius:99px}
.wh{display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.wstats{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;margin:12px 0}
.stat.bal{grid-column:span 2;display:flex;gap:14px;align-items:center;justify-content:space-between}.stat.bal .v{font-size:18px}
.stat.bal .ch{font-size:12.5px;font-weight:600;margin-top:1px}.spark{flex:1 1 80px;min-width:60px;max-width:220px;height:40px}
@media (max-width:520px){.stat.bal{grid-column:1/-1}}
.form{display:grid;gap:18px;max-width:680px}
.sets{display:grid;gap:16px;max-width:780px}.sets h2{margin:0}.pair{display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start}@media (max-width:560px){.pair{grid-template-columns:1fr}}
.swrow{display:flex;align-items:center;gap:10px;padding:12px 0;border-top:1px solid var(--line)}.swrow>div{display:grid;gap:2px;flex:1;min-width:0}.swrow>div span{font-size:12.5px;color:var(--mute)}.swrow .pill{margin:0}.swrow .switch{margin:0!important}
.setfold{margin:0}.setfold>summary{padding:2px}.savebar{position:sticky;bottom:0;z-index:5;display:flex;gap:12px;align-items:center;flex-wrap:wrap;padding:12px 18px;border:1px solid var(--line);border-radius:14px;background:var(--card);box-shadow:var(--shadow)}
label{display:grid;gap:6px;font-weight:600}label span{font-weight:400;color:var(--mute);font-size:12.5px}
.note{display:flex;gap:10px;padding:12px 14px;border-radius:12px;background:var(--accent-bg);color:var(--ink);font-size:13px}
#toast{position:fixed;right:16px;bottom:16px;left:16px;display:grid;gap:8px;justify-items:end;z-index:20;pointer-events:none}
#toast div{pointer-events:auto;max-width:420px;width:100%;background:var(--card);border:1px solid var(--line2);border-left:4px solid var(--down);color:var(--ink);border-radius:12px;padding:12px 14px;box-shadow:0 12px 40px #00000073;cursor:pointer;animation:in .25s ease-out}
#toast div.warn{border-left-color:var(--warn)}#toast div.ok{border-left-color:var(--up)}#toast small{display:block;color:var(--mute)}
@keyframes in{from{transform:translateY(12px);opacity:0}to{transform:none;opacity:1}}
dialog{width:min(760px,calc(100vw - 32px));max-height:calc(100vh - 48px);overflow:auto;background:var(--card);color:var(--ink);border:1px solid var(--line2);border-radius:16px;padding:18px 20px 20px;box-shadow:0 24px 80px #0000008c}
dialog::backdrop{background:#05070bb3;backdrop-filter:blur(2px)}
.dh{display:flex;align-items:center;justify-content:space-between;gap:12px}.dh b{font-size:15px}
.pill.chk{cursor:pointer;font:inherit;font-size:12px;max-width:190px;overflow:hidden;text-overflow:ellipsis}.pill.chk:hover{filter:brightness(1.15)}
.tsec h3{display:flex;gap:8px;align-items:center;font-size:12px;text-transform:uppercase;letter-spacing:.5px;color:var(--mute);margin:18px 0 2px}.tsec h3 span{color:var(--faint)}
.trow{display:grid;grid-template-columns:minmax(0,1fr) 120px 210px;gap:14px;align-items:center;padding:11px 2px;border-top:1px solid var(--line)}.trow.s{grid-template-columns:minmax(0,1fr) 120px}
.trow .tn{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.trow .sub{color:var(--mute);font-size:12.5px;margin-top:2px;white-space:normal}
.tp{text-align:right;font-variant-numeric:tabular-nums}.pnl{font-weight:700}.pct{font-size:12px;font-weight:600;opacity:.85}.tc{text-align:right}
.trow.s{padding:8px 2px}
.cmp{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:6px 22px;align-items:center;font-size:12.5px;color:var(--mute)}.cmp b{color:var(--ink);font-weight:600}.cmp .pill{margin:0 8px 0 0}.warnc{color:var(--warn)}
.tc{display:flex;flex-wrap:wrap;gap:4px;justify-content:flex-end}.tc .pill{margin:0}.pill.big{cursor:pointer;font:inherit;font-size:12px}
.bw{border-top:1px solid var(--line);padding:12px 0}.bwh{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;align-items:center}.bwh .pill{margin:0 0 0 4px}
.bwg{display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:10px;margin-top:8px;font-size:13px;align-items:start}.bwg .k{font-size:10.5px;color:var(--faint);text-transform:uppercase;letter-spacing:.5px;font-weight:600}
@media (max-width:640px){.bwg{grid-template-columns:1fr 1fr}.bwg .r{text-align:left}}.trow.s .pnl{font-size:13.5px}
.res{display:inline-block;font-size:10.5px;font-weight:800;letter-spacing:.5px;padding:1px 6px;border-radius:5px;margin-right:8px;vertical-align:1px}.res.win{background:var(--up-bg);color:var(--up)}.res.loss{background:var(--down-bg);color:var(--down)}
.tsec h3 b{font-weight:700}
.hist{margin-top:16px}.hist .res{margin-right:6px}
.cal{margin-bottom:14px}.calhead{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px}.calhead b{font-size:15px;min-width:130px;text-align:center}
.cgrid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px}.cdow{font-size:11px;color:var(--faint);text-transform:uppercase;letter-spacing:.5px;text-align:center;padding-bottom:2px}
.cday{display:flex;flex-direction:column;align-items:flex-start;gap:1px;min-height:64px;padding:6px 8px;border:1px solid var(--line);border-radius:10px;background:var(--card2);color:var(--ink);font:inherit;text-align:left;cursor:pointer;min-width:0;overflow:hidden}
.cday.blank{border:0;background:none}.cday.none{cursor:default;opacity:.55}
.cday.up{background:color-mix(in srgb,var(--up) var(--a),var(--card2))}.cday.dn{background:color-mix(in srgb,var(--down) var(--a),var(--card2))}
.cday .dnum{font-size:11px;color:var(--mute)}.cday b{font-size:13px;font-variant-numeric:tabular-nums}.cday small{font-size:10.5px;color:var(--mute)}
.cday.today{border-color:var(--ink)}.cday.sel{outline:2px solid var(--accent,#5b6cff);outline-offset:1px}
.cday:not(.none):not(.blank):hover{border-color:var(--line2)}
.histbar{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;font-size:12.5px;color:var(--mute);margin:4px 0 2px}
@media (max-width:640px){.cgrid{gap:3px}.cday{min-height:48px;padding:4px 3px;border-radius:7px}.cday b{font-size:10px;letter-spacing:-.3px}.cday small{display:none}.cdow{font-size:9.5px}}
@media (max-width:640px){.hist .opt,.hist .toklink .faint{display:none}.hist th,.hist td{padding:9px 5px}.hist td:first-child{max-width:130px;overflow:hidden;text-overflow:ellipsis}.hist .res{margin-right:3px}}
details{margin-top:10px}summary{cursor:pointer;color:var(--accent);font-size:13px;font-weight:600;padding:8px 2px;list-style:none}summary::-webkit-details-marker{display:none}summary::before{content:"▸ "}details[open]>summary::before{content:"▾ "}
@media (max-width:640px){.trow{grid-template-columns:minmax(0,1fr) auto}.tc{grid-column:1/-1;justify-content:flex-start;margin-top:-4px}}
.toklink{color:inherit}.toklink:hover b{color:var(--accent);text-decoration:underline}
.hidden{display:none!important}
.filters{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px 10px}.filters label{font-size:11px;color:var(--faint);text-transform:uppercase;letter-spacing:.4px;font-weight:600;display:flex;flex-direction:column;gap:4px}.filters input,.filters select{padding:7px 10px;font-size:13.5px;text-transform:none;letter-spacing:0;font-weight:400;color:var(--fg,inherit)}.filters .btn{height:34px}
.chart{margin-top:14px;background:var(--card2);border:1px solid var(--line);border-radius:10px;padding:8px 10px 4px}.chart .tfs{display:flex;gap:6px;align-items:center;font-size:12px;color:var(--faint)}.chart .tfs button{background:none;border:1px solid var(--line2);border-radius:7px;padding:2px 8px;font-size:12px;cursor:pointer;color:var(--mute)}.chart .tfs button.on{border-color:var(--accent);color:var(--ink)}.chart svg{display:block;width:100%;height:240px}
.presets{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px}.presets:empty{display:none}.preset{display:inline-flex;align-items:center;border:1px solid var(--line2);border-radius:999px;font-size:12.5px;overflow:hidden}.preset button{background:none;border:0;padding:4px 9px;cursor:pointer;color:var(--ink)}.preset button+button{padding:4px 7px;color:var(--faint);border-left:1px solid var(--line)}.preset .bell.on{color:var(--warn)}
.links{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}.desc{font-size:12.5px;color:var(--mute);margin-top:8px;max-height:3.6em;overflow:hidden}
.twocol{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px;margin-top:14px}.mini{background:var(--card2);border:1px solid var(--line);border-radius:10px;padding:8px 10px;font-size:12.5px}.mini h3{font-size:11px;color:var(--faint);text-transform:uppercase;letter-spacing:.5px;margin:2px 0 6px}.mini table td{padding:3px 4px}.mini .feed{max-height:260px;overflow-y:auto}
.tag{display:inline-block;font-size:10.5px;font-weight:600;padding:0 5px;border-radius:5px;margin-left:3px;background:var(--line);color:var(--mute)}.tag.dev,.tag.bundle{background:var(--down-bg);color:var(--down)}.tag.sniper{background:var(--warn-bg);color:var(--warn)}.tag.smart,.tag.copied{background:var(--accent-bg);color:var(--accent)}.tag.you{background:var(--up-bg);color:var(--up)}
.warnc{color:var(--warn)}
#tl tbody tr{cursor:pointer}#tl tbody tr:hover{background:var(--card2)}
</style></head><body>
<header><div class="bar">
<div class="brand"><img class="logo" src="/favicon.svg" alt="">PumpBot Desk</div>
<span id="live" class="live"><i></i><span>Live</span></span>
<nav id="tabs"><button data-t="positions" class="on">Positions</button><button data-t="wallets">Copied wallets</button><button data-t="check">Check token</button><button data-t="bot">Paper bot</button><button data-t="settings">Settings</button></nav>
<div class="right"><button id="sound" class="btn ghost" title="Sound on alerts"></button><span class="who mute" id="who"></span><div class="avatar" id="ava"></div>
<form method="post" action="/logout"><button class="btn ghost" title="Log out">Log out</button></form></div>
</div></header>
<main>
<section id="t-positions">
  <div id="setup" class="note hidden"><span>👋</span><span><b>Start here:</b> add your copy-trade wallet and the wallets you copy in <a href="#" data-go="settings">Settings</a>. Public addresses only. Never paste a private key or seed phrase into any website.</span></div>
  <div class="kpis">
    <div class="card kpi"><div class="k">Portfolio value</div><div class="v num" id="k-val">—</div><div class="s num" id="k-usd">&nbsp;</div></div>
    <div class="card kpi"><div class="k">P&amp;L (tracked)</div><div class="v num" id="k-pnl">—</div><div class="s" id="k-pnls">&nbsp;</div></div>
    <div class="card kpi"><div class="k">Positions</div><div class="v num" id="k-n">—</div><div class="s" id="k-ns">&nbsp;</div></div>
    <div class="card kpi"><div class="k">Need attention</div><div class="v num" id="k-hot">—</div><div class="s" id="k-hots">sell signals</div></div>
  </div>
  <div class="layout">
    <div class="card"><div class="head"><h2>Positions</h2><span id="posinfo" class="mute" style="font-size:12px"></span><span class="hbtns"><button class="btn primary sm hidden" id="buynew">Buy a token</button><button class="btn ghost sm hidden" id="closeempty" title="Each sold-out token leaves an empty account holding ~0.002 SOL of rent; closing it gives the SOL back"></button><button class="btn sell sm hidden" id="sellall">Sell all</button></span></div>
      <div class="faint" style="font-size:12px;margin-top:-6px" id="posnote"></div>
      <div id="pos"></div></div>
    <div class="card side"><div class="head"><h2>Alerts</h2><span class="mute" id="acount" style="font-size:12px"></span></div>
      <div class="feed" id="alerts"><div class="empty" style="padding:20px 0"><b>No alerts yet</b>You get one when a wallet you copy sells, the dev sells, or a token you hold is dumped.</div></div></div>
  </div>
  <div class="card hist"><div class="head"><h2>History</h2><span id="histsum" class="mute" style="font-size:12px"></span><span id="histat" class="faint" style="font-size:12px;margin-left:auto"></span></div>
    <div id="hist"><div class="empty">Loading…</div></div></div>
</section>
<section id="t-wallets" class="hidden"><div id="wal"></div></section>
<section id="t-check" class="hidden"><div class="card"><div class="head"><h2>Tokens now</h2><span id="tlinfo" class="mute" style="font-size:12px"></span></div>
  <div id="presets" class="presets"></div>
  <form id="tlf" class="filters">
    <label>Market cap min ($)<input name="minMcap" inputmode="decimal" placeholder="e.g. 5000"></label>
    <label>Market cap max ($)<input name="maxMcap" inputmode="decimal" placeholder="any"></label>
    <label>Age min (minutes)<input name="minAge" inputmode="decimal" placeholder="0"></label>
    <label>Age max (minutes)<input name="maxAge" inputmode="decimal" placeholder="any"></label>
    <label>Traded within<select name="active"><option value="1">1 min</option><option value="5">5 min</option><option value="10" selected>10 min</option><option value="60">1 hour</option><option value="1440">24 hours</option></select></label>
    <label>Volume 5m min (SOL)<input name="minVol" inputmode="decimal" placeholder="0"></label>
    <label>Change 5m min (%)<input name="minChange" inputmode="decimal" placeholder="any"></label>
    <label>Holders min<input name="minHolders" inputmode="numeric" placeholder="0"></label>
    <label>Off high max (%)<input name="maxOffHigh" inputmode="decimal" placeholder="any"></label>
    <label>Dump risk max (%)<input name="maxRisk" inputmode="decimal" placeholder="any"></label>
    <label>Bundles hold max (%)<input name="maxBundle" inputmode="decimal" placeholder="any"></label>
    <label>Top 10 max (%)<input name="maxTop10" inputmode="decimal" placeholder="any"></label>
    <label>Dev sold<select name="devSold"><option value="">Show all</option><option value="hide">Hide if dev sold</option></select></label>
    <label>Copied wallet<select name="copied"><option value="">Show all</option><option value="only">Only tokens it bought</option></select></label>
    <label>Type<select name="venue"><option value="">All</option><option value="curve">On the curve</option><option value="migrated">Migrated</option></select></label>
    <label>Name / symbol<input name="q" autocomplete="off" placeholder="search"></label>
    <label>Sort by<select name="sort"><option value="vol">Volume 5m</option><option value="change">Change 5m</option><option value="mcap">Market cap</option><option value="new">Newest</option><option value="holders">Holders</option><option value="active">Last trade</option><option value="risk">Lowest dump risk</option><option value="top10">Lowest top 10</option></select></label>
    <label>&nbsp;<span style="display:flex;gap:6px"><button type="button" class="btn ghost" id="tlreset">Reset</button><button type="button" class="btn" id="tlsave">Save preset</button></span></label>
  </form>
  <div class="faint" style="font-size:12px;margin:8px 0">Tokens seen by the live feed in the last 24 h. Age counts from the launch, or from when we first saw the token if the launch was missed (marked ~). Click a token for the full check.</div>
  <div id="tl"><div class="empty">Loading…</div></div></div>
  <div class="card"><div class="head"><h2>Check a token</h2></div>
  <form id="checkf" class="search"><input id="mint" placeholder="Paste a token address (mint)" autocomplete="off"><button class="btn primary">Check</button></form>
  <div id="chk"></div></div>
  <div class="card"><div class="head"><h2>My buy notes</h2><span id="notesn" class="mute" style="font-size:12px"></span></div>
  <div class="faint" style="font-size:12px;margin-top:-6px">Press "I'd buy this" on a token check whenever a token looks like a buy to you. Its state is saved, so your picks can be tested against all other tokens later.</div>
  <div id="notes"></div></div></section>
<section id="t-bot" class="hidden"><div id="botv"></div></section>
<section id="t-settings" class="hidden"><form id="setf" class="sets">
<div class="card"><div class="head"><h2>Copy trading</h2><span id="a-today" class="mute" style="font-size:12px"></span></div>
  <div class="faint" style="font-size:12.5px;margin:-4px 0 6px">Copies the wallets under “Wallets I copy”, using your trading wallet. Turn GMGN’s copy trade off, or both will trade.</div>
  <div class="swrow"><div><b>Auto-buy</b><span>Buy when a copied wallet buys a new token</span></div><span id="a-st" class="pill"></span><label class="switch" title="Turn auto-buy on or off"><input type="checkbox" id="a-on"><i></i></label></div>
  <div class="swrow"><div><b>Auto-sell</b><span>When a copied wallet sells, sell the same part of yours (all of it at 90%+; under 10% is skipped)</span></div><span id="f-st" class="pill"></span><label class="switch" title="Turn auto-sell on or off"><input type="checkbox" id="a-follow"><i></i></label></div>
  <div class="form" style="margin-top:14px"><div class="pair">
    <label>SOL per buy <span>Each auto-buy</span><input id="a-sol" type="number" min="0.001" step="0.001"></label>
    <label>Daily limit (SOL) <span>No more auto-buys after this</span><input id="a-cap" type="number" min="0.01" step="0.01"></label></div>
    <label class="chk"><input type="checkbox" id="a-risk"> Skip risky tokens <span>(dev sold out, dumping, high dump risk)</span></label>
    <label class="chk"><input type="checkbox" id="a-cl"> Skip coins that fail the checklist <span>(dev sold out, bundle still holding &gt;5%, a wallet over 20%, dump risk 25%+)</span></label>
    <label>Min holders <span>Skip coins with fewer holders seen; 0 = off. On past copy trades 10 skipped 2 of 3 buys and cut the loss from −11% to −2.5%, but did not make it profitable</span><input id="a-hold" type="number" min="0" max="1000" step="1"></label></div></div>
<div class="card"><div class="head"><h2>Exit rules</h2><span id="x-st" class="pill"></span></div>
  <div class="faint" style="font-size:12.5px;margin:-4px 0 6px">For auto-buys of the wallets listed here only. Every rule is optional: with no steps and no stop, nothing is sold by these rules. While a stop is on, that wallet’s sells are not followed until the first take profit; otherwise Auto-sell works as usual. New rules apply to new buys.</div>
  <div class="form"><label>Wallets <span>Copied wallets these rules apply to, one per line</span><textarea id="x-w" rows="2" spellcheck="false"></textarea></label>
    <div><div style="font-weight:600;font-size:13px">Take profit steps</div><div class="faint" style="font-size:12.5px;margin:2px 0 8px">Each step sells this % of the position you bought, at that multiple of your entry price. None = no take profit.</div>
      <div id="x-steps"></div><button type="button" id="x-add" class="btn ghost sm">Add step</button></div>
    <label>Stop <span>Sell everything this % below entry, while no take profit was sold. 0 = no stop</span><input id="x-s" type="number" min="0" max="99" step="1" style="max-width:160px"></label>
    <label class="chk"><input type="checkbox" id="x-e"> After a take profit, sell the rest if the price falls back to entry</label></div></div>
<div class="card"><div class="head"><h2>Wallets</h2></div><div class="form">
  <label>My wallets <span>Public addresses, one per line</span><textarea id="s-w" rows="2" spellcheck="false"></textarea></label>
  <label>Wallets I copy <span>One per line</span><textarea id="s-c" rows="2" spellcheck="false"></textarea></label></div></div>
<div class="card"><div class="head"><h2>Trading wallet</h2><span style="display:flex;gap:10px;align-items:center"><span id="k-st" class="pill"></span><label class="switch" title="Turn trading on or off"><input type="checkbox" id="k-on"><i></i></label></span></div><div class="form">
  <label>Private key <span>Must belong to one of “My wallets”. Kept on the server, never shown again. Keep only trading money in this wallet.</span>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><input id="s-k" type="password" autocomplete="off" spellcheck="false" style="max-width:420px;font-weight:400"><button type="button" id="k-rm" class="btn ghost sm hidden">Remove key</button></div></label>
  <label>Extra buy wallets <span>Optional. More private keys, one per line, each one of “My wallets”. “Buy from all wallets” in the buy window then buys with all of them at once.</span>
    <textarea id="s-xk" rows="2" autocomplete="off" spellcheck="false" style="max-width:420px;font-weight:400;-webkit-text-security:disc"></textarea>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span id="xk-list" class="mute" style="font-size:12px"></span><button type="button" id="xk-rm" class="btn ghost sm hidden">Remove extra wallets</button></div></label>
  <label>Max SOL per trade <span>Bigger buys are refused</span><input id="s-mb" type="number" min="0.001" max="10" step="0.001" style="max-width:160px"></label></div></div>
<div class="card"><div class="head"><h2>Telegram alerts</h2></div><div class="form">
  <label>Chat id <span>Optional. Get the number from @userinfobot, then press Start in the PumpBot bot.</span><input id="s-t" inputmode="numeric" style="max-width:260px"></label></div></div>
<div class="card"><details class="setfold"><summary>Advanced: slippage, fast sending, GMGN key</summary><div class="form" style="margin-top:8px"><div class="pair">
    <label>Slippage % <span>15–25% is usual on pump.fun</span><input id="s-sl" type="number" min="1" max="50" step="1"></label>
    <label>Fast sending <span>Helius Sender tip per trade</span><select id="s-tip"><option value="0">Off</option><option value="0.0002">Tip 0.0002 SOL</option><option value="0.001">Tip 0.001 SOL (fastest)</option></select></label></div>
  <label>GMGN API key <span>Optional: shows copied wallets’ profit and win rate. <a id="g-new" href="https://gmgn.ai/ai" target="_blank" rel="noopener">Create one ↗</a> with “Enable Trading” off.</span>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><input id="s-g" type="password" autocomplete="off" spellcheck="false" style="max-width:360px;font-weight:400"><button type="button" id="g-rm" class="btn ghost sm hidden">Remove key</button></div></label></div></details></div>
<div class="savebar"><button class="btn primary">Save settings</button><span id="setmsg"></span></div></form>
<div class="card" style="margin-top:16px"><details class="setfold"><summary>Change password</summary><form id="pwf" class="form" style="margin-top:8px">
  <label>Current password<input id="pw-c" type="password" autocomplete="current-password" style="max-width:360px"></label>
  <label>New password <span>At least 10 characters, used nowhere else: this login can trade</span><input id="pw-n" type="password" autocomplete="new-password" minlength="10" style="max-width:360px"></label>
  <label>Repeat new password<input id="pw-r" type="password" autocomplete="new-password" style="max-width:360px"></label>
  <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><button class="btn primary">Change password</button><span id="pwmsg"></span></div>
  <div class="faint" style="font-size:12px">Your other devices get logged out.</div></form></details></div></section>
</main><div id="toast"></div>
<dialog id="dlg"><div class="dh"><b id="dlgt">Token check</b><button class="btn ghost sm" data-close title="Close">✕</button></div><div id="dlgb"></div></dialog>
<script>
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const sol = (x, d = 3) => x == null ? "—" : (+x).toFixed(d);
const sgn = (x, d = 3) => x == null ? "—" : (x >= 0 ? "+" : "−") + Math.abs(x).toFixed(d);
const cls = (x) => x == null ? "" : x >= 0 ? "up" : "down";
const short = (a) => a.slice(0, 4) + "…" + a.slice(-4);
const ago = (t) => { const s = (Date.now() - t) / 1000; return s < 60 ? Math.round(s) + "s" : s < 3600 ? Math.round(s / 60) + "m" : s < 86400 ? (s / 3600).toFixed(1) + "h" : Math.round(s / 86400) + "d"; };
const dur = (s) => s < 3600 ? Math.round(s / 60) + "m" : s < 86400 ? (s / 3600).toFixed(1) + "h" : (s / 86400).toFixed(1) + "d";
const fmtK = (x) => x >= 1e6 ? (x / 1e6).toFixed(2) + "M" : x >= 1e3 ? (x / 1e3).toFixed(1) + "K" : x.toFixed(0);
let me = null, tab = "positions", lastAlert = 0, firstLoad = true, sound = false, unseen = 0;
try { sound = localStorage.getItem("sound") === "1"; } catch {}
const usd = (mcapSol) => me && me.solUsd && mcapSol != null ? "$" + fmtK(mcapSol * me.solUsd) : sol(mcapSol, 0) + " SOL";
const solUsd = (x) => me && me.solUsd && x != null ? "≈ $" + (x * me.solUsd).toLocaleString(undefined, { maximumFractionDigits: 0 }) : "";
const tokUrl = (mint) => me.links[0].url.replace("{mint}", mint);
const ext = (href, label, c) => '<a class="' + c + '" target="_blank" rel="noopener noreferrer" href="' + esc(href) + '">' + label + "</a>";
const sellBtns = (mint) => me.links.map((l, i) => ext(l.url.replace("{mint}", mint), i === 0 ? "Sell on " + esc(l.label) + " ↗" : esc(l.label), i === 0 ? "btn sell" : "btn sm")).join("");
// trading from the site: only when the user stored a key, and only for that wallet
const canTrade = (wallet) => me.trade.wallet && me.trade.enabled && (!wallet || wallet === me.trade.wallet);
const sellNow = (mint, label) => '<button class="btn sell" data-sell="' + esc(mint) + '" data-pct="100">' + (label || "Sell 100%") + "</button>" +
  '<button class="btn sm" data-sell="' + esc(mint) + '" data-pct="50">50%</button><button class="btn sm" data-sell="' + esc(mint) + '" data-pct="25">25%</button>';
const sellPos = (mint, symbol) => '<button class="btn sell" data-sell="' + esc(mint) + '" data-pct="100">Sell</button><button class="btn sm" data-sell="' + esc(mint) + '" data-pct="50" title="Sell half">½</button>' +
  '<button class="btn sm buymore" data-buyask="' + esc(mint) + '" data-sym="' + esc(symbol || "") + '" title="Buy more">Buy</button>';
const buyRow = (mint) => canTrade() ? '<div class="buyrow"><input class="buyamt" type="number" min="0.001" step="0.01" value="' + Math.min(0.05, me.trade.maxBuySol) + '"> <span class="mute">SOL</span><button class="btn primary" data-buy="' + esc(mint) + '">Buy</button>' + sellNow(mint, "Sell all") + "</div>" : "";
const pills = (sigs) => sigs.map((s) => '<span class="pill ' + s.level + '">' + esc(s.text) + "</span>").join("");
// token avatar: initials on a color from the mint
const ava = (sym, mint) => { let h = 0; for (const c of mint) h = (h * 31 + c.charCodeAt(0)) % 360; return '<div class="ava" style="background:linear-gradient(135deg,hsl(' + h + ' 65% 50%),hsl(' + ((h + 40) % 360) + ' 70% 40%))">' + esc((sym || "?").replace(/[^\\p{L}\\p{N}]/gu, "").slice(0, 2).toUpperCase() || "?") + "</div>"; };
const copyBtn = (text) => '<button class="copy" title="Copy address" data-copy="' + esc(text) + '">⧉</button>';
const level = (sigs) => sigs.some((x) => x.level === "high") ? "hot" : sigs.length ? "warn" : "";

async function api(path, opt) {
  const r = await fetch(path, opt);
  if (r.status === 401) { location.reload(); throw new Error("logged out"); }
  return r.json();
}
function setLive(ok) { $("#live").classList.toggle("off", !ok); $("#live span").textContent = ok ? "Live" : "Reconnecting"; }

function show(t) {
  tab = t;
  for (const b of document.querySelectorAll("#tabs button")) b.classList.toggle("on", b.dataset.t === t);
  for (const s of document.querySelectorAll("main > section")) s.classList.toggle("hidden", s.id !== "t-" + t);
  for (const id of ["#wal", "#botv"]) if (!$(id).innerHTML) $(id).innerHTML = '<div class="card"><div class="empty">Loading…</div></div>';
  tick();
}
$("#tabs").onclick = (e) => { const b = e.target.closest("button"); if (b && b.dataset.t) show(b.dataset.t); };
document.addEventListener("click", (e) => {
  const g = e.target.closest("[data-go]"); if (g) { e.preventDefault(); if ($("#dlg").open) $("#dlg").close(); show(g.dataset.go); return; }
  const k = e.target.closest("[data-check]"); if (k) { $("#dlgt").textContent = "Token check"; $("#dlg").showModal(); check(k.dataset.check, $("#dlgb")); return; }
  const bw = e.target.closest("[data-big]"); if (bw) { $("#dlgt").textContent = "Big wallets in this token"; $("#dlg").showModal(); bigWallets(bw.dataset.big); return; }
  const dy = e.target.closest("[data-day]"); if (dy) { histDay = dy.dataset.day && dy.dataset.day !== histDay ? dy.dataset.day : null; renderHistory(); return; }
  const cm = e.target.closest("[data-cal]"); if (cm) { const n = new Date(), m = calMonth || new Date(n.getFullYear(), n.getMonth(), 1); calMonth = new Date(m.getFullYear(), m.getMonth() + +cm.dataset.cal, 1); renderHistory(); return; }
  if (e.target.closest("#buynew")) { buyDialog("", ""); return; }
  const ba = e.target.closest("[data-buyask]"); if (ba) { buyDialog(ba.dataset.buyask, ba.dataset.sym); return; }
  const am = e.target.closest("[data-amt]"); if (am) { $("#b-amt").value = am.dataset.amt; return; }
  if (e.target.closest("[data-buyquote]")) { buyQuote(); return; }
  const sb = e.target.closest("[data-sell]"); if (sb) { openTrade("sell", sb.dataset.sell, +sb.dataset.pct); return; }
  const bb = e.target.closest("[data-buy]"); if (bb) { openTrade("buy", bb.dataset.buy, +bb.parentNode.querySelector(".buyamt").value); return; }
  const ok = e.target.closest("[data-confirm]"); if (ok) { runTrade(ok); return; }
  if (e.target.closest("[data-close]")) { $("#dlg").close(); return; }
  if (e.target.id === "dlg") { // the backdrop counts as the dialog itself: close only outside its box
    const r = e.target.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) $("#dlg").close();
    return;
  }
  const c = e.target.closest("[data-copy]"); if (c) { copy(c.dataset.copy); c.textContent = "✓"; setTimeout(() => (c.textContent = "⧉"), 1200); }
});
function copy(text) {
  // navigator.clipboard needs HTTPS; fall back to a hidden textarea
  if (navigator.clipboard && window.isSecureContext) return void navigator.clipboard.writeText(text);
  const t = document.createElement("textarea"); t.value = text; t.style.position = "fixed"; t.style.opacity = "0";
  document.body.appendChild(t); t.select(); try { document.execCommand("copy"); } catch {} t.remove();
}

function setSound() { $("#sound").innerHTML = sound ? "🔔<span> Sound</span>" : "🔕<span> Muted</span>"; }
$("#sound").onclick = () => { sound = !sound; try { localStorage.setItem("sound", sound ? "1" : "0"); } catch {} setSound(); if (sound) beep(); };
let actx = null;
function beep() {
  try {
    actx = actx || new AudioContext();
    for (const [i, f] of [[0, 880], [1, 660], [2, 880]]) {
      const o = actx.createOscillator(), g = actx.createGain();
      o.frequency.value = f; o.connect(g); g.connect(actx.destination);
      g.gain.setValueAtTime(0.15, actx.currentTime + i * 0.18); g.gain.setValueAtTime(0, actx.currentTime + i * 0.18 + 0.14);
      o.start(actx.currentTime + i * 0.18); o.stop(actx.currentTime + i * 0.18 + 0.15);
    }
  } catch {}
}
function toast(a) {
  const d = document.createElement("div");
  d.className = a.level;
  d.innerHTML = "<b>" + esc(a.symbol) + "</b> " + esc(a.text) + "<small>tap to dismiss</small>";
  d.onclick = () => d.remove();
  $("#toast").prepend(d);
  setTimeout(() => d.remove(), 30000);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) { unseen = 0; document.title = "PumpBot Desk"; } });

const alertLog = [];
function onAlerts(list) {
  if (!list.length) return;
  lastAlert = list[list.length - 1].id;
  alertLog.unshift(...list.slice().reverse());
  alertLog.splice(100);
  if (!firstLoad) {
    for (const a of list) toast(a);
    if (sound && list.some((a) => a.level === "high")) beep();
    if (document.hidden) { unseen += list.length; document.title = "(" + unseen + ") 🚨 PumpBot Desk"; }
  }
  renderAlerts();
}
function renderAlerts() {
  if (!alertLog.length) return;
  $("#acount").textContent = alertLog.length + (alertLog.length === 100 ? "+" : "");
  $("#alerts").innerHTML = alertLog.map((a) => '<div class="al ' + a.level + '"><i></i><div><div><b>' + esc(a.symbol) + "</b> " + esc(a.text) + '</div><div class="meta">' + ago(a.t) + ' ago · <a target="_blank" rel="noopener noreferrer" href="' + esc(tokUrl(a.mint)) + '">open ↗</a></div></div></div>').join("");
}

// under a position: the copied wallet's buy vs mine and whether it still holds; what selling all would get
function posStatus(p) {
  const st = p.leader && p.leader.position, high = p.signals.find((x) => x.level === "high");
  if (st && st.status === "out") return '<span class="pill high">copied wallet sold out</span>';
  if (st && st.status === "partial") return '<span class="pill warn">copied wallet sold ' + Math.round((1 - st.heldPct) * 100) + "%</span>";
  if (high) return '<span class="pill high">' + esc(high.text) + "</span>";
  if (st) return '<span class="pill ok">copied wallet holding</span>';
  return p.signals.length ? '<span class="pill warn">' + esc(p.signals[0].text) + "</span>" : '<span class="pill">no copied wallet trade</span>';
}
function cmpLine(p) {
  const parts = [], L = p.leader, q = p.liquidity;
  if (L) {
    const st = L.position;
    const pill = !st ? "" : st.status === "out" ? '<span class="pill high">copied wallet SOLD OUT</span>' : st.status === "partial" ? '<span class="pill warn">copied wallet sold ' + Math.round((1 - st.heldPct) * 100) + "%</span>" : '<span class="pill ok">copied wallet holding</span>';
    const lag = p.entryMcap && L.entryMcap ? (p.entryMcap / L.entryMcap - 1) * 100 : null;
    parts.push("<span>" + pill + "It bought at <b>" + usd(L.entryMcap) + "</b>" + (p.entryMcap ? " · you at <b>" + usd(p.entryMcap) + "</b>" +
      (lag != null ? ' <span class="' + (lag > 15 ? "down" : "mute") + '" title="How much higher you bought than the copied wallet">(' + sgn(lag, 0) + "%)</span>" : "") : "") + "</span>");
  } else parts.push('<span class="faint">No copied wallet trade seen in this token</span>');
  if (q && q.sol != null) parts.push("<span>Liquidity <b>" + sol(q.sol, 1) + " SOL</b>" + (q.pool ? "" : " in curve") + " · selling all ≈ <b>" + sol(q.outSol, 3) + " SOL</b> " +
    '<span class="' + (q.impactPct > 15 ? "down" : q.impactPct > 5 ? "warnc" : "mute") + '">(−' + q.impactPct.toFixed(1) + "% price impact)</span></span>");
  else if (q) parts.push('<span class="faint">Liquidity loading…</span>');
  return '<div class="cmp">' + parts.join("") + "</div>";
}
// my own ended trades (sold out after a buy read from the chain), newest first
const heldFor = (ms) => (ms < 60000 ? Math.round(ms / 1000) + "s" : dur(ms / 1000));
function histRow(t) {
  const p = t.position;
  return "<tr><td>" + (p.pnlSol >= 0 ? '<span class="res win">WIN</span>' : '<span class="res loss">LOSS</span>') + ext(tokUrl(t.mint), "<b>" + esc(t.symbol) + '</b> <span class="faint">' + esc((t.name || "").slice(0, 22)) + "</span>", "toklink") + "</td>" +
    '<td class="r opt">' + sol(p.buySol, 3) + '</td><td class="r opt">' + sol(p.buySol + p.pnlSol, 3) + "</td>" +
    '<td class="r ' + cls(p.pnlSol) + '"><b>' + sgn(p.pnlSol, 3) + "</b></td>" +
    '<td class="r ' + cls(p.pnlSol) + '">' + (p.pnlPct != null ? sgn(p.pnlPct, 0) + "%" : "—") + "</td>" +
    '<td class="r mute opt">' + heldFor(t.lastT - t.firstT) + '</td><td class="r mute">' + ago(t.lastT) + '<span class="opt"> ago</span></td></tr>';
}
// History: a calendar of daily P&L (by the day a trade ended, in your time zone) over the list of ended trades
let hist = { v: -1, R: [], loading: false }, histDay = null, calMonth = null;
const dayKey = (t) => { const d = new Date(t); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
const csol = (v) => (v < 0 ? "−" : "+") + Math.abs(v).toFixed(Math.abs(v) < 0.1 ? 3 : 2);
async function loadHistory(v) {
  if (hist.loading) return;
  hist.loading = true;
  try {
    const d = await api("/api/history");
    hist = { v: d.version, R: d.results, loading: false };
    renderHistory();
  } finally { hist.loading = false; }
}
function sumUp(R) {
  const total = R.reduce((a, t) => a + t.position.pnlSol, 0), spent = R.reduce((a, t) => a + t.position.buySol, 0), wins = R.filter((t) => t.position.pnlSol >= 0).length;
  return R.length + " ended · " + wins + " won · " + (R.length - wins) + ' lost · <b class="' + cls(total) + '">' + sgn(total, 3) + " SOL</b>" + (spent > 0 ? ' <span class="' + cls(total) + '">(' + sgn((total / spent) * 100, 0) + "%)</span>" : "");
}
function calendar(R) {
  const by = {};
  for (const t of R) { const k = dayKey(t.lastT), x = by[k] || (by[k] = { pnl: 0, n: 0 }); x.pnl += t.position.pnlSol; x.n++; }
  const now = new Date(), m = calMonth || new Date(now.getFullYear(), now.getMonth(), 1);
  const y = m.getFullYear(), mo = m.getMonth(), days = new Date(y, mo + 1, 0).getDate(), lead = (new Date(y, mo, 1).getDay() + 6) % 7;
  const keys = Array.from({ length: days }, (_, i) => y + "-" + String(mo + 1).padStart(2, "0") + "-" + String(i + 1).padStart(2, "0"));
  const inMonth = keys.filter((k) => by[k]), max = Math.max(...inMonth.map((k) => Math.abs(by[k].pnl)), 1e-9);
  const total = inMonth.reduce((a, k) => a + by[k].pnl, 0), up = inMonth.filter((k) => by[k].pnl >= 0).length;
  const first = R.length ? new Date(R[R.length - 1].lastT) : now;
  const canBack = new Date(first.getFullYear(), first.getMonth(), 1) < m, canFwd = new Date(now.getFullYear(), now.getMonth(), 1) > m;
  const today = dayKey(Date.now());
  let cells = "";
  for (let i = 0; i < lead; i++) cells += '<div class="cday blank"></div>';
  keys.forEach((k, i) => {
    const x = by[k], a = x ? Math.round(12 + 40 * Math.abs(x.pnl) / max) : 0;
    cells += '<button class="cday' + (x ? (x.pnl >= 0 ? " up" : " dn") : " none") + (k === today ? " today" : "") + (k === histDay ? " sel" : "") + '"' + (x ? ' data-day="' + k + '" style="--a:' + a + '%"' : " disabled") + ">" +
      '<span class="dnum">' + (i + 1) + "</span>" + (x ? '<b class="' + cls(x.pnl) + '">' + csol(x.pnl) + '</b><small>' + x.n + " trade" + (x.n === 1 ? "" : "s") + "</small>" : "") + "</button>";
  });
  return '<div class="cal"><div class="calhead"><button class="btn sm ghost" data-cal="-1"' + (canBack ? "" : " disabled") + ' title="Previous month">‹</button>' +
    "<b>" + m.toLocaleString("en-US", { month: "long", year: "numeric" }) + "</b>" +
    '<button class="btn sm ghost" data-cal="1"' + (canFwd ? "" : " disabled") + ' title="Next month">›</button>' +
    '<span class="mute" style="font-size:12px;margin-left:auto">' + (inMonth.length ? 'month <b class="' + cls(total) + '">' + sgn(total, 3) + " SOL</b> · " + up + " up / " + (inMonth.length - up) + " down days" : "no ended trades this month") + "</span></div>" +
    '<div class="cgrid">' + ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => '<div class="cdow">' + d + "</div>").join("") + cells + "</div></div>";
}
function renderHistory() {
  const R = hist.R;
  if (!R.length) { $("#histsum").textContent = ""; $("#hist").innerHTML = '<div class="empty"><b>No ended trades yet</b>Tokens you bought and then sold out of show up here, with a daily P&amp;L calendar.</div>'; return; }
  const rows = histDay ? R.filter((t) => dayKey(t.lastT) === histDay) : R;
  const label = histDay ? new Date(histDay + "T12:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) + ': ' : "All: ";
  $("#histsum").innerHTML = label + sumUp(rows);
  const table = (rows) => '<div class="scroll"><table><thead><tr><th>Token</th><th class="r opt">Bought</th><th class="r opt">Sold</th><th class="r">P&amp;L SOL</th><th class="r">%</th><th class="r opt">Held</th><th class="r">Ended</th></tr></thead><tbody>' + rows.map(histRow).join("") + "</tbody></table></div>";
  const list = histDay ? table(rows) : table(rows.slice(0, 15)) + (rows.length > 15 ? fold("hist", "Show " + (rows.length - 15) + " more", table(rows.slice(15))) : "");
  $("#hist").innerHTML = calendar(R) +
    '<div class="histbar"><span>' + (histDay ? "Trades that ended on this day" : "Latest ended trades") + "</span>" + (histDay ? '<button class="btn sm ghost" data-day="">Show all days</button>' : '<span class="faint">Click a day to see its trades</span>') + "</div>" + list +
    '<div class="faint" style="font-size:12px;margin-top:8px">Amounts are what left and came back to your wallet, fees included. A trade counts on the day you sold out. Read from the chain every minute and right after each trade.</div>';
}

async function positions() {
  const d = await api("/api/positions?since=" + lastAlert);
  me.solUsd = d.solUsd;
  onAlerts(d.alerts);
  firstLoad = false;
  $("#setup").classList.toggle("hidden", me.settings.wallets.length > 0 && me.settings.copied.length > 0);
  const errs = d.wallets.filter((w) => w.error).map((w) => short(w.wallet) + ": " + w.error);
  const oldest = d.wallets.length ? Math.min(...d.wallets.map((w) => w.at)) : 0;
  // dead tokens (no price, or worth under 0.001 SOL) go on one line at the end
  const dust = d.positions.filter((p) => !(p.valueSol >= 0.001));
  const live = d.positions.filter((p) => p.valueSol >= 0.001);
  sellable = live.filter((p) => canTrade(p.wallet));
  $("#sellall").classList.toggle("hidden", !sellable.length || !!sellingAll);
  $("#buynew").classList.toggle("hidden", !canTrade());
  // empty token accounts of the trading wallet: rent the user can take back
  const tw = d.wallets.find((w) => canTrade(w.wallet));
  emptyAcc = tw && tw.empty && tw.empty.n ? tw.empty : { n: 0, sol: 0 };
  $("#closeempty").classList.toggle("hidden", !emptyAcc.n || closing);
  $("#sellall").style.marginLeft = emptyAcc.n && !closing ? "" : "auto";
  $("#closeempty").textContent = "Close " + emptyAcc.n + " empty account" + (emptyAcc.n === 1 ? "" : "s") + " (+" + sol(emptyAcc.sol, 3) + " SOL)";
  const rank = (p) => (p.signals.some((x) => x.level === "high") ? 2 : p.signals.length ? 1 : 0);
  live.sort((a, b) => rank(b) - rank(a) || b.valueSol - a.valueSol);
  const total = live.reduce((a, p) => a + p.valueSol, 0);
  const tracked = live.filter((p) => p.pnlSol != null);
  const pnl = tracked.reduce((a, p) => a + p.pnlSol, 0);
  const hot = live.filter((p) => rank(p) === 2).length;
  // your wallets' own SOL plus the tokens in them
  const cash = d.wallets.reduce((a, w) => a + (w.sol || 0), 0), cashKnown = d.wallets.some((w) => w.sol != null);
  $("#k-val").textContent = d.wallets.length ? sol(total + cash) + " SOL" : "—";
  const rent = d.wallets.reduce((a, w) => a + (w.empty ? w.empty.sol : 0), 0);
  $("#k-usd").textContent = cashKnown ? sol(cash) + " SOL + " + sol(total) + " in tokens" + (rent >= 0.001 ? " + " + sol(rent, 3) + " in empty accounts" : "") + (solUsd(total + cash) ? " · " + solUsd(total + cash) : "") : solUsd(total) || " ";
  $("#k-pnl").innerHTML = tracked.length ? '<span class="' + cls(pnl) + '">' + sgn(pnl) + " SOL</span>" : "—";
  $("#k-pnls").textContent = tracked.length ? tracked.length + " of " + live.length + " positions tracked" : "for buys the site saw";
  $("#k-n").textContent = d.wallets.length ? live.length : "—";
  $("#k-ns").textContent = dust.length ? "+ " + dust.length + " dust" : d.wallets.length + " wallet" + (d.wallets.length === 1 ? "" : "s");
  $("#k-hot").innerHTML = d.wallets.length ? '<span class="' + (hot ? "down" : "up") + '">' + hot + "</span>" : "—";
  $("#posinfo").innerHTML = (oldest ? (Date.now() - oldest > 60_000 ? '<span class="down">balances ' + ago(oldest) + " old: tokens you sold may still show</span>" : "balances " + ago(oldest) + " ago") :d.wallets.length ? "loading balances…" : "") + (errs.length ? ' · <span class="down">' + esc(errs.join("; ")) + "</span>" : "");
  $("#histat").textContent = d.historyAt ? "updated " + ago(d.historyAt) + " ago" : "";
  if (d.wallets.length && d.historyVersion !== hist.v) loadHistory(d.historyVersion);
  if (!d.wallets.length) { $("#pos").innerHTML = '<div class="empty"><b>No wallets yet</b>Add your copy-trade wallet in <a href="#" data-go="settings">Settings</a>.</div>'; return; }
  if (!d.positions.length) { $("#pos").innerHTML = '<div class="empty"><b>No tokens right now</b>New buys from your copy trade show up here within ~20 s.</div>'; return; }
  $("#pos").innerHTML = (live.length ? "" : '<div class="empty"><b>Nothing worth more than 0.001 SOL</b></div>') + live.map((p) => {
    const s = p.summary;
    const extra = (s && !s.live ? '<span class="pill">price may lag</span>' : "") + (!s ? '<span class="pill">waiting for trades</span>' : "");
    const sub = (s && s.ageMs != null ? dur(s.ageMs / 1000) + " old" : esc(p.name || short(p.mint))) + (me.settings.wallets.length > 1 ? " · " + short(p.wallet) : "");
    const pnl = p.pnlSol == null ? '<span class="faint" title="Bought before the site saw it">—</span>'
      : '<span class="' + cls(p.pnlSol) + '">' + sgn(p.pnlPct, 0) + "%<small>" + sgn(p.pnlSol, 3) + "</small></span>";
    const more = '<div class="more">' + cmpLine(p) +
      "<div>Market cap <b>" + usd(p.mcap) + "</b>" + (s && s.change5m != null ? ' <span class="' + cls(s.change5m) + '">' + sgn(s.change5m * 100, 0) + "% in 5 min</span>" : "") +
        ' · net flow 60 s <b class="' + (s ? cls(s.net60s) : "") + '">' + (s ? sgn(s.net60s, 2) + " SOL" : "—") + "</b> · " + esc(p.name || "") + " " + copyBtn(p.mint) + "</div>" +
      "<div>" + (p.signals.length ? pills(p.signals) : '<span class="pill ok">no sell signals</span>') + extra + "</div>" +
      '<div style="display:flex;gap:4px;flex-wrap:wrap">' + me.links.map((l) => ext(l.url.replace("{mint}", p.mint), esc(l.label), "btn ghost sm")).join("") + "</div></div>";
    return '<div class="pos ' + level(p.signals) + '">' +
      '<div class="tok">' + ava(p.symbol, p.mint) + '<div class="t"><b>' + esc(p.symbol) + '</b><div class="sub">' + sub + "</div></div></div>" +
      '<div class="m"><div class="k">Value</div><div class="v">' + sol(p.valueSol) + ' <span class="faint">SOL</span></div></div>' +
      '<div class="m"><div class="k">P&amp;L</div><div class="v pnlv">' + pnl + "</div></div>" +
      '<div class="st">' + posStatus(p) + "</div>" +
      '<div class="acts">' + (canTrade(p.wallet) ? sellPos(p.mint, p.symbol) : ext(tokUrl(p.mint), "Sell on " + esc(me.links[0].label) + " ↗", "btn sell")) + "</div>" +
      fold("pos:" + p.mint, "Details", more) + "</div>";
  }).join("") + (dust.length ? '<div class="dust">' + dust.length + " dust / no price: " + dust.slice(0, 40).map((p) => ext(tokUrl(p.mint), esc(p.symbol), "")).join(", ") + (dust.length > 40 ? " …" : "") + "</div>" : "");
}

// small line chart of SOL balance samples, green when it ends higher than it started
function spark(series) {
  if (!series || series.length < 2) return "";
  const lo = Math.min(...series), hi = Math.max(...series), span = hi - lo || 1, n = series.length - 1;
  const pts = series.map((v, i) => (i / n * 200).toFixed(1) + "," + (36 - (v - lo) / span * 32).toFixed(1)).join(" ");
  const c = series[n] >= series[0] ? "var(--up)" : "var(--down)";
  return '<svg class="spark" viewBox="0 0 200 40" preserveAspectRatio="none"><polyline points="' + pts + '" fill="none" stroke="' + c + '" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>';
}
function balanceTile(b) {
  if (!b) return '<div class="stat bal"><div><div class="k">SOL balance</div><div class="v faint">loading…</div></div></div>';
  const pct = b.sol - b.change > 0 ? (b.change / (b.sol - b.change)) * 100 : null;
  const span = Date.now() - b.since >= 86400000 - 600000 ? "24h" : "since " + ago(b.since) + " ago";
  return '<div class="stat bal"><div><div class="k">SOL balance</div><div class="v">' + sol(b.sol) + ' <span class="faint" style="font-size:12px">SOL</span></div>' +
    '<div class="ch ' + cls(b.change) + '">' + sgn(b.change) + (pct != null ? " (" + sgn(pct, 1) + "%)" : "") + ' <span class="faint" style="font-weight:500">' + span + "</span></div></div>" + spark(b.series) + "</div>";
}

// GMGN tiles: profit 7d / 30d, win rate, open profit (the user's own GMGN key)
function gmgnTiles(g, st) {
  if (!g) return "";
  const money = (v) => '<span class="' + cls(v) + '">' + (v < 0 ? "−$" : "+$") + Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: 0 }) + "</span>";
  const prof = (k, x) => x ? st(k, money(x.realized) + (x.pnl != null ? ' <span class="faint" style="font-size:12px">' + sgn(x.pnl * 100, 0) + "%</span>" : "")) : "";
  const a = g.d7 || g.d30;
  return prof("GMGN 7d profit", g.d7) + prof("GMGN 30d profit", g.d30) +
    (a && a.winRate != null ? st("GMGN win rate 7d", Math.round(a.winRate * 100) + '% <span class="faint" style="font-size:12px">' + a.buys + "B / " + a.sells + "S</span>") : "") +
    (a ? st("GMGN open profit", money(a.unrealized)) : "");
}
function gmgnNote(s) {
  if (!s.set) return '<div class="note"><span>🔑</span><span>Add your own <b>GMGN API key</b> in <a href="#" data-go="settings">Settings</a> to see each wallet’s profit and win rate from GMGN.</span></div>';
  if (s.error) return '<div class="note"><span>⚠️</span><span>GMGN: ' + esc(s.error) + (s.at ? " · showing data from " + ago(s.at) + " ago" : "") + "</span></div>";
  if (!s.at) return '<div class="note"><span>⏳</span><span>Loading GMGN data…</span></div>';
  return "";
}

// one row per token: name, when / how much, profit, and (while held) the check
function tokRow(t, held) {
  const p = t.position;
  const pnl = p && p.pnlSol != null ? '<div class="pnl ' + cls(p.pnlSol) + '">' + sgn(p.pnlSol, 2) + " SOL</div>" + (p.pnlPct != null ? '<div class="pct ' + cls(p.pnlSol) + '">' + sgn(p.pnlPct, 0) + "%</div>" : "") : '<div class="faint">—</div>';
  const sub = held
    ? ["bought " + sol(p.buySol, 2) + " SOL", ago(t.firstT) + " ago", p.status === "partial" ? "sold " + Math.round((1 - p.heldPct) * 100) + "%" : ""].filter(Boolean).join(" · ")
    : "bought " + sol(p.buySol, 2) + " SOL · held " + ((t.lastT - t.firstT) < 60000 ? Math.round((t.lastT - t.firstT) / 1000) + "s" : dur((t.lastT - t.firstT) / 1000)) + " · ended " + ago(t.lastT) + " ago";
  const res = held ? "" : p.pnlSol >= 0 ? '<span class="res win">WIN</span>' : '<span class="res loss">LOSS</span>';
  return '<div class="trow' + (held ? "" : " s") + '"><div class="tn">' + res + ext(tokUrl(t.mint), "<b>" + esc(t.symbol) + '</b> <span class="faint">' + esc((t.name || "").slice(0, 28)) + "</span>", "toklink") +
    '<div class="sub">' + sub + '</div></div><div class="tp">' + pnl + "</div>" + (held ? '<div class="tc">' + bigBtn(t) + checkPill(t) +
      (canTrade() ? '<button class="btn sm buymore" data-buyask="' + esc(t.mint) + '" data-sym="' + esc(t.symbol || "") + '" title="Buy this token yourself (you choose the amount and confirm)">Buy</button>' : "") + "</div>" : "") + "</div>";
}
function bigBtn(t) {
  const b = t.big || { n: 0, smart: 0 };
  const label = b.n ? b.n + " big" + (b.smart ? " · " + b.smart + " smart" : "") : "big wallets";
  return '<button class="pill big' + (b.smart ? " ok" : "") + '" data-big="' + esc(t.mint) + '" title="Smart wallets and large holders in this token">🐋 ' + label + "</button>";
}

const TAGS = { smart: ["smart wallet", "ok"], profitable: ["profitable", ""], renowned: ["KOL", "ok"], kol: ["KOL", "ok"], dev: ["dev", "high"], creator: ["dev", "high"],
  bundler: ["bundler", "warn"], sniper: ["sniper", "warn"], rat_trader: ["insider", "high"], fresh_wallet: ["fresh wallet", "warn"], whale: ["whale", ""], paper_hands: ["paper hands", ""] };
const bigTries = {};
async function bigWallets(mint, again) {
  const el = $("#dlgb");
  if (!again) { bigTries[mint] = 0; el.dataset.mint = mint; el.innerHTML = '<div class="empty">Loading…</div>'; }
  const d = await api("/api/bigwallets?mint=" + encodeURIComponent(mint));
  if (d.error) { el.innerHTML = '<div class="verdict high">' + esc(d.error) + "</div>"; return; }
  const gm = d.source === "gmgn";
  const money = (u, sl, signed) => u != null ? (signed ? (u < 0 ? "−$" : "+$") : "$") + fmtK(Math.abs(u)) : sl != null ? (signed ? sgn(sl, 2) : sol(sl, 2)) + " SOL" : "—";
  const rows = d.wallets.map((w) => {
    const tags = w.tags.map((t) => TAGS[t]).filter(Boolean).filter((x, i, a) => a.findIndex((y) => y[0] === x[0]) === i)
      .map(([l, c]) => '<span class="pill ' + c + '">' + l + "</span>").join("") + (w.mine ? '<span class="pill">your wallet</span>' : "");
    const acct = w.accountUsd != null ? ' <span class="mute">· account $' + fmtK(w.accountUsd) + "</span>" : ' <span class="faint">· account …</span>';
    const who = (w.name ? "<b>" + esc(w.name) + "</b> " : "") + '<span class="mono' + (w.name ? " faint" : "") + '">' + short(w.wallet) + "</span> " + copyBtn(w.wallet) +
      (w.twitter ? " " + ext("https://x.com/" + encodeURIComponent(w.twitter), "@" + esc(w.twitter), "") : "") + acct;
    const pnl = w.pnlUsd != null || w.pnlSol != null
      ? '<span class="' + cls(w.pnlUsd != null ? w.pnlUsd : w.pnlSol) + '">' + money(w.pnlUsd, w.pnlSol, true) + (w.pnlPct != null ? " (" + sgn(w.pnlPct, 0) + "%)" : "") + "</span>" : '<span class="faint">—</span>';
    const bought = w.boughtMcapUsd != null ? "$" + fmtK(w.boughtMcapUsd) : w.boughtMcapSol != null ? usd(w.boughtMcapSol) : '<span class="faint">before we watched</span>';
    return '<div class="bw"><div class="bwh"><div class="who">' + who + "</div><div>" + tags + "</div></div>" +
      '<div class="bwg"><div><div class="k">Holds</div><b>' + w.pct.toFixed(2) + '%</b> <span class="mute">' + money(w.valueUsd, w.valueSol) + "</span></div>" +
      '<div><div class="k">Bought at mcap</div><b>' + bought + "</b>" + (w.soldPct != null && w.soldPct >= 1 ? ' <span class="mute">· sold ' + Math.round(w.soldPct) + "%</span>" : "") + "</div>" +
      '<div><div class="k">Profit on this token</div><b>' + pnl + "</b>" +
        (w.paid != null ? '<div class="faint" style="font-size:12px;margin-top:2px">paid ' + money(gm ? w.paid : null, gm ? null : w.paid) + (w.soldFor ? " · sold for " + money(gm ? w.soldFor : null, gm ? null : w.soldFor) : "") + " · still holds " + money(w.valueUsd, w.valueSol) + "</div>" : "") + "</div>" +
      '<div class="r">' + ext("https://pump.fun/profile/" + w.wallet, "pump.fun ↗", "") + " " + ext("https://gmgn.ai/sol/address/" + w.wallet, "GMGN ↗", "") + "</div></div></div>";
  }).join("");
  // account balances are read in the background: look again shortly while some are still unknown
  if (d.wallets.some((w) => w.accountUsd == null) && (bigTries[mint] = (bigTries[mint] || 0) + 1) <= 4)
    setTimeout(() => { if ($("#dlg").open && $("#dlgb").dataset.mint === mint) bigWallets(mint, true); }, 3000);
  el.dataset.mint = mint;
  el.innerHTML = '<div class="sub" style="margin:4px 0 10px"><b>' + esc(d.symbol || short(mint)) + "</b> " + esc(d.name || "") + " · " + d.wallets.filter((w) => !w.mine).length + " big wallets" + (d.wallets.some((w) => w.mine) ? " + yours" : "") + " · data: " +
    (gm ? "GMGN" : "trades this site saw (last 24 h)") + "</div>" +
    (d.note ? '<div class="note" style="margin-bottom:10px"><span>⚠️</span><span>' + esc(d.note) + "</span></div>" : "") +
    (!d.hasKey ? '<div class="note" style="margin-bottom:10px"><span>🔑</span><span>Add your <b>GMGN API key</b> in <a href="#" data-go="settings" data-close>Settings</a> for wallet names, X handles and buys from before the site was watching. Usernames: tap <b>pump.fun ↗</b>.</span></div>' : "") +
    (rows || '<div class="empty">No smart wallets or holders with 1%+ found.</div>') +
    '<div class="faint" style="font-size:12px;margin-top:10px">Profit on this token = sold for + still holds − paid, at today’s price. Red: that wallet is losing on this token right now, even if it has not sold. Account = its SOL balance, not its profit.</div>' +
    '<div class="faint" style="font-size:12px;margin-top:6px">Smart wallet = profitable (made 2+ SOL in the last 7 days) and $10K+ in the account (SOL balance).</div>';
}

// <details> stay open across the 3-second redraws
const opened = new Set();
document.addEventListener("toggle", (e) => { const k = e.target.dataset && e.target.dataset.k; if (k) e.target.open ? opened.add(k) : opened.delete(k); }, true);
const fold = (k, label, inner) => '<details data-k="' + k + '"' + (opened.has(k) ? " open" : "") + "><summary>" + label + "</summary>" + inner + "</details>";

// the token check's verdict on a trade row; click it for the full check
function checkPill(t) {
  const sigs = t.signals, lv = sigs ? level(sigs) : null;
  const [c, text] = !sigs ? ["", "no data"] : lv === "hot" ? ["high", sigs.find((x) => x.level === "high").text] : lv ? ["warn", sigs[0].text] : ["ok", "no warnings"];
  const title = sigs && sigs.length ? sigs.map((x) => x.text).join(", ") : "Open the token check";
  return '<button class="pill chk ' + c + '" data-check="' + esc(t.mint) + '" title="' + esc(title) + '">' + esc(text) + (sigs && sigs.length > 1 ? " +" + (sigs.length - 1) : "") + "</button>";
}

async function wallets() {
  const d = await api("/api/wallets");
  if (!d.wallets.length) { $("#wal").innerHTML = '<div class="card"><div class="empty"><b>No copied wallets</b>Add the wallets you copy in <a href="#" data-go="settings">Settings</a>.</div></div>'; return; }
  $("#wal").innerHTML = gmgnNote(d.gmgn) + d.wallets.map((w) => {
    const st = (k, v) => '<div class="stat"><div class="k">' + k + '</div><div class="v">' + v + "</div></div>";
    const score = w.score ? st("7-day PnL", '<span class="' + cls(w.score.pnl) + '">' + sgn(w.score.pnl, 1) + " SOL</span>") + st("Win rate", Math.round(w.score.winRate * 100) + "% of " + w.score.closed) + st("Flips < 60s", Math.round(w.score.flip * 100) + "%") : "";
    const held = w.tokens.filter((t) => t.position && (t.position.status === "holding" || t.position.status === "partial"));
    // ended positions: sold out after a buy we saw (a sell without its buy has no result)
    const ended = w.tokens.filter((t) => t.position && t.position.status === "out");
    const total = ended.reduce((a, t) => a + t.position.pnlSol, 0), wins = ended.filter((t) => t.position.pnlSol >= 0).length;
    const lists = '<div class="tsec"><h3>Holding now <span>' + held.length + "</span></h3>" + (held.length ? held.slice(0, 8).map((t) => tokRow(t, true)).join("") +
      (held.length > 8 ? fold("held:" + w.wallet, "Show " + (held.length - 8) + " more", held.slice(8).map((t) => tokRow(t, true)).join("")) : "") : '<div class="empty">Holds nothing we saw it buy.</div>') + "</div>" +
      (ended.length ? '<div class="tsec"><h3>Results <span>' + ended.length + " ended · " + wins + " won · " + (ended.length - wins) + ' lost · <b class="' + cls(total) + '">' + sgn(total, 2) + " SOL</b></span></h3>" +
        ended.slice(0, 3).map((t) => tokRow(t, false)).join("") +
        (ended.length > 3 ? fold("ended:" + w.wallet, "Show " + (ended.length - 3) + " more results", ended.slice(3).map((t) => tokRow(t, false)).join("")) : "") + "</div>" : "");
    return '<div class="card"><div class="wh"><div class="tok">' + ava(w.wallet.slice(0, 2), w.wallet) + '<div class="t"><b class="mono" style="font-size:13px">' + short(w.wallet) + " " + copyBtn(w.wallet) + '</b><div class="sub">' + (w.smart ? '<span class="pill ok">smart wallet</span>' : w.score ? '<span class="pill">profitable · under $10K</span>' : '<span class="pill">not a smart wallet</span>') +
      (w.gmgn ? w.gmgn.tags.map((t) => ' <span class="pill">' + esc(t.replace(/_/g, " ")) + "</span>").join("") + (w.gmgn.twitter ? " " + ext("https://x.com/" + encodeURIComponent(w.gmgn.twitter), "@" + esc(w.gmgn.twitter), "") : "") : "") + "</div></div></div>" +
      ext("https://gmgn.ai/sol/address/" + w.wallet, "GMGN ↗", "btn sm") + "</div>" +
      '<div class="wstats">' + balanceTile(w.balance) + st("Buys 24h", w.buys24h) + st("Sells 24h", w.sells24h) + st("Net 24h", '<span class="' + cls(w.net24h) + '">' + sgn(w.net24h, 2) + " SOL</span>") + st("Holding now", held.length) + gmgnTiles(w.gmgn, st) + score + "</div>" +
      (w.tokens.length ? lists : '<div class="empty">No trades seen in the last 24 h.</div>') + "</div>";
  }).join("");
}

// "I'd buy this": saved with the token's state now, to test the user's picks later
const noteRow = (mint) => '<form class="search notef" data-mint="' + esc(mint) + '" style="margin-top:14px"><input class="notet" maxlength="300" placeholder="Why? (optional, e.g. dev holds, strong buyers after dip)" autocomplete="off"><button class="btn">📝 I&#39;d buy this</button></form>';
document.addEventListener("submit", async (e) => {
  const f = e.target.closest(".notef"); if (!f) return;
  e.preventDefault();
  const b = f.querySelector("button"); b.disabled = true;
  const x = await api("/api/note", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mint: f.dataset.mint, text: f.querySelector(".notet").value }) }).catch((er) => ({ error: er.message }));
  b.textContent = x.ok ? "✓ Noted" : x.error || "failed";
  if (x.ok) { f.querySelector(".notet").value = ""; notes(); }
  setTimeout(() => { b.disabled = false; b.textContent = "📝 I'd buy this"; }, 2000);
});
// "Tokens now": the live book with the user's filters (kept in this browser)
const TLKEY = "tokenFilters";
try { const f = JSON.parse(localStorage.getItem(TLKEY) || "{}"); for (const [k, v] of Object.entries(f)) { const el = $("#tlf").elements[k]; if (el) el.value = v; } } catch {}
let tlTimer = null;
$("#tlf").oninput = () => {
  const f = Object.fromEntries(new FormData($("#tlf")));
  try { localStorage.setItem(TLKEY, JSON.stringify(f)); } catch {}
  clearTimeout(tlTimer); tlTimer = setTimeout(tokenList, 300);
};
$("#tlf").onsubmit = (e) => e.preventDefault();
$("#tlreset").onclick = () => { $("#tlf").reset(); try { localStorage.removeItem(TLKEY); } catch {} tokenList(); };
$("#tl").onclick = (e) => { const r = e.target.closest("tr[data-mint]"); if (r && !e.target.closest("[data-copy]")) { $("#dlgt").textContent = "Token check"; $("#dlg").showModal(); check(r.dataset.mint, $("#dlgb")); } };
async function tokenList() {
  const qs = new URLSearchParams(Object.entries(Object.fromEntries(new FormData($("#tlf")))).filter(([, v]) => v !== ""));
  const d = await api("/api/tokens?" + qs);
  $("#tlinfo").textContent = d.total + " match" + (d.total === 1 ? "" : "es") + (d.total > d.tokens.length ? " · showing " + d.tokens.length : "") + (d.capped ? " · narrow the filters: risk filters see the top 1500" : "");
  $("#tl").innerHTML = !d.tokens.length ? '<div class="empty">No token matches these filters.</div>' : '<div class="scroll"><table><thead><tr><th>Token</th><th class="r">Market cap</th><th class="r">High</th><th class="r">Off high</th><th class="r">Age</th><th class="r">Vol 5m</th><th class="r">5m</th><th class="r">Holders</th><th class="r">Top 10</th><th class="r">Dump risk</th><th class="r">Bundles</th><th>Dev</th><th class="r">Last trade</th><th></th></tr></thead><tbody>' +
    d.tokens.map((t) => '<tr data-mint="' + esc(t.mint) + '"><td><b>' + esc(t.symbol) + '</b> <span class="faint" style="font-size:12px">' + esc((t.name || "").slice(0, 24)) + "</span>" + copiedLabel(t.copied) + "</td>" +
      '<td class="r">' + usd(t.mcap) + '</td><td class="r mute">' + usd(t.ath) + '</td>' + offHigh(t) + '<td class="r">' + (t.launchSeen ? "" : "~") + (t.ageMin < 1 ? Math.round(t.ageMin * 60) + "s" : dur(t.ageMin * 60)) + '</td><td class="r">' + sol(t.vol5m, 1) + "</td>" +
      '<td class="r ' + (t.change5m == null ? "" : cls(t.change5m)) + '">' + (t.change5m == null ? "—" : sgn(t.change5m * 100, 0) + "%") + '</td><td class="r">' + t.holders + '</td><td class="r' + (t.top10 >= 50 ? " down" : "") + '">' + Math.round(t.top10) + "%</td>" +
      '<td class="r' + (t.risk != null && t.risk >= 0.25 ? " down" : "") + '">' + (t.risk == null ? '<span class="faint">—</span>' : Math.round(t.risk * 100) + "%") + "</td>" +
      '<td class="r' + (t.bundlePct != null && t.bundlePct >= 20 ? " down" : "") + '">' + (t.bundlePct == null ? '<span class="faint">—</span>' : Math.round(t.bundlePct) + "%") + "</td>" +
      "<td>" + (t.devSold == null ? '<span class="faint">—</span>' : t.devSold ? '<span class="down">sold</span>' : '<span class="mute">holds ' + t.devHoldPct.toFixed(1) + "%</span>") + "</td>" +
      '<td class="r mute">' + ago(t.lastT) + "</td>" +
      "<td>" + (t.migrated ? '<span class="pill">migrated</span>' : "") + "</td></tr>").join("") + "</tbody></table></div>";
}

// saved filter presets (on the server, so alerts work with the page closed)
let presets = [];
const formNow = () => Object.fromEntries([...new FormData($("#tlf"))].filter(([, v]) => v !== ""));
function drawPresets() {
  $("#presets").innerHTML = presets.map((p, i) => '<span class="preset"><button type="button" data-pi="' + i + '" title="Apply">' + esc(p.name) + '</button><button type="button" class="bell' + (p.alert ? " on" : "") + '" data-pb="' + i + '" title="' + (p.alert ? "Alerts on: you get an alert when a new token matches. Click to turn off" : "Alert me when a new token matches") + '">' + (p.alert ? "🔔" : "🔕") + '</button><button type="button" data-pd="' + i + '" title="Delete">×</button></span>').join("");
}
async function savePresets() {
  const d = await api("/api/presets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ presets }) }).catch(() => null);
  if (d && d.presets) presets = d.presets;
  drawPresets();
}
api("/api/presets").then((d) => { presets = d.presets || []; drawPresets(); }).catch(() => {});
$("#tlsave").onclick = () => {
  const name = prompt("Name for these filters (e.g. fresh runners):");
  if (!name) return;
  presets.push({ name: name.slice(0, 40), alert: false, filters: formNow() });
  savePresets();
};
$("#presets").onclick = (e) => {
  const a = e.target.closest("[data-pi]"), b = e.target.closest("[data-pb]"), x = e.target.closest("[data-pd]");
  if (a) { const f = presets[+a.dataset.pi].filters; $("#tlf").reset(); for (const [k, v] of Object.entries(f)) { const el = $("#tlf").elements[k]; if (el) el.value = v; } $("#tlf").oninput(); }
  if (b) { presets[+b.dataset.pb].alert = !presets[+b.dataset.pb].alert; savePresets(); }
  if (x && confirm('Delete preset "' + presets[+x.dataset.pd].name + '"?')) { presets.splice(+x.dataset.pd, 1); savePresets(); }
};

async function notes() {
  const d = await api("/api/notes");
  $("#notesn").textContent = d.total ? d.total + " noted" : "";
  $("#notes").innerHTML = !d.notes.length ? '<div class="empty">No notes yet.</div>' : '<div class="scroll"><table><thead><tr><th>When</th><th>Token</th><th>Why</th><th class="r">Mcap then</th><th class="r">High 1h</th><th class="r">Low 1h</th><th class="r">Now</th></tr></thead><tbody>' +
    d.notes.map((n) => {
      const ch = n.mcap && n.nowMcap ? n.nowMcap / n.mcap - 1 : null;
      const rel = (v) => v == null || !n.mcap ? '<span class="faint">—</span>' : usd(v) + ' <span class="' + cls(v / n.mcap - 1) + '">' + sgn((v / n.mcap - 1) * 100, 0) + "%</span>" + (n.done ? "" : ' <span class="faint" title="still within the hour">…</span>');
      return "<tr><td class=mute>" + ago(n.t) + '</td><td><button class="pill chk" data-check="' + esc(n.mint) + '">' + esc(n.symbol || short(n.mint)) + "</button></td><td>" + esc(n.text) + '</td><td class="r">' + (n.mcap == null ? "—" : usd(n.mcap)) + '</td><td class="r">' + rel(n.hi1h) + '</td><td class="r">' + rel(n.lo1h) + '</td><td class="r">' + (n.nowMcap == null ? "—" : usd(n.nowMcap) + (ch == null ? "" : ' <span class="' + cls(ch) + '">' + sgn(ch * 100, 0) + "%</span>")) + "</td></tr>";
    }).join("") + "</tbody></table></div>";
}

// candle chart of the last hour of trades (market cap in USD), redrawn every 3 s while it is on screen
const TFS = [5, 15, 60, 300];
let chartTf = 0; try { chartTf = +localStorage.getItem("chartTf") || 0; } catch {}
function chartBox(mint) {
  return '<div class="chart" data-chart="' + esc(mint) + '"><div class="tfs">' + TFS.map((s) => '<button type="button" data-tf="' + s + '">' + (s < 60 ? s + "s" : s / 60 + "m") + "</button>").join("") +
    '<span style="margin-left:auto" class="cinfo">last 60 min · live feed</span></div><svg></svg></div>';
}
async function drawChart(box) {
  const d = await api("/api/chart?mint=" + encodeURIComponent(box.dataset.chart)).catch(() => null);
  if (!d || !box.isConnected) return;
  const svg = box.querySelector("svg"), W = svg.clientWidth || 600, H = 240, padR = 62, volH = 40, top = 8, bottom = 18;
  const tr = d.trades;
  if (!tr.length) { svg.innerHTML = '<text x="50%" y="50%" text-anchor="middle" fill="var(--faint)" font-size="13">No trades in the last hour</text>'; return; }
  const span = (Date.now() - tr[0][0]) / 1000;
  const tf = chartTf || TFS.find((s) => span / s <= 60) || 300;
  for (const b of box.querySelectorAll("[data-tf]")) b.classList.toggle("on", +b.dataset.tf === tf);
  const ms = tf * 1000, n = Math.max(10, Math.floor((W - padR) / 9));
  const end = Math.floor(Date.now() / ms) * ms, start = end - (n - 1) * ms;
  let prev = d.before ?? tr[0][1];
  for (const x of tr) { if (x[0] >= start) break; prev = x[1]; }
  const cs = [];
  let i = 0;
  for (let b = start; b <= end; b += ms) {
    const c = { o: prev, h: prev, l: prev, c: prev, buy: 0, sell: 0 };
    while (i < tr.length && tr[i][0] < b + ms) {
      const x = tr[i++];
      if (x[0] < b) continue;
      c.h = Math.max(c.h, x[1]); c.l = Math.min(c.l, x[1]); c.c = x[1];
      x[3] ? (c.buy += x[2]) : (c.sell += x[2]);
    }
    prev = c.c; cs.push(c);
  }
  // before the token appeared: no candle
  const first = Math.floor(tr[0][0] / ms) * ms;
  const vis = cs.map((c, k) => (start + k * ms >= first ? c : null));
  const lo = Math.min(...vis.filter(Boolean).map((c) => c.l)), hi = Math.max(...vis.filter(Boolean).map((c) => c.h));
  const pr = hi - lo || hi * 0.02 || 1, y0 = lo - pr * 0.05, y1 = hi + pr * 0.05;
  const ph = H - volH - top - bottom, Y = (v) => top + ph - ((v - y0) / (y1 - y0)) * ph;
  const vmax = Math.max(...vis.filter(Boolean).map((c) => c.buy + c.sell), 1e-9);
  const cw = (W - padR) / n, bw = Math.max(1, cw * 0.65);
  let out = "";
  for (let k = 0; k <= 3; k++) {
    const v = y0 + ((y1 - y0) * k) / 3, y = Y(v);
    out += '<line x1="0" x2="' + (W - padR) + '" y1="' + y + '" y2="' + y + '" stroke="var(--line)" stroke-width="1"/><text x="' + (W - padR + 6) + '" y="' + (y + 4) + '" fill="var(--faint)" font-size="11">' + usd(v) + "</text>";
  }
  vis.forEach((c, k) => {
    if (!c) return;
    const x = k * cw + cw / 2, up = c.c >= c.o, col = up ? "var(--up)" : "var(--down)";
    out += '<line x1="' + x + '" x2="' + x + '" y1="' + Y(c.h) + '" y2="' + Y(c.l) + '" stroke="' + col + '" stroke-width="1"/>';
    const yt = Y(Math.max(c.o, c.c)), yb = Y(Math.min(c.o, c.c));
    out += '<rect x="' + (x - bw / 2) + '" y="' + yt + '" width="' + bw + '" height="' + Math.max(1, yb - yt) + '" fill="' + col + '"/>';
    const v = c.buy + c.sell;
    if (v > 0) { const vh = (v / vmax) * (volH - 4); out += '<rect x="' + (x - bw / 2) + '" y="' + (H - bottom - vh) + '" width="' + bw + '" height="' + vh + '" fill="' + col + '" opacity=".35"/>'; }
  });
  for (let k = 0; k < n; k += Math.ceil(n / 5)) {
    const t = new Date(start + k * ms);
    out += '<text x="' + (k * cw + cw / 2) + '" y="' + (H - 4) + '" text-anchor="middle" fill="var(--faint)" font-size="11">' + t.toTimeString().slice(0, tf < 60 ? 8 : 5) + "</text>";
  }
  // the user's own and copied wallets' trades: ▲ buy below the candle, ▼ sell above it
  for (const m of d.marks || []) {
    if (m.t < start) continue;
    const k = Math.floor((m.t - start) / ms), x = k * cw + cw / 2, y = Y(m.mcap), col = m.buy ? "var(--up)" : "var(--down)";
    const pts = m.buy ? [x, y + 4, x - 5, y + 13, x + 5, y + 13] : [x, y - 4, x - 5, y - 13, x + 5, y - 13];
    out += '<polygon points="' + pts.join(",") + '" fill="' + col + '" stroke="var(--bg)" stroke-width="1"><title>' + esc(m.who + (m.buy ? " bought " : " sold ") + sol(m.sol, 3) + " SOL at " + usd(m.mcap)) + "</title></polygon>";
  }
  const last = tr[tr.length - 1][1], ly = Y(last);
  out += '<line x1="0" x2="' + (W - padR) + '" y1="' + ly + '" y2="' + ly + '" stroke="var(--accent)" stroke-dasharray="3 3" stroke-width="1"/><rect x="' + (W - padR + 2) + '" y="' + (ly - 9) + '" width="' + (padR - 4) + '" height="18" rx="4" fill="var(--accent)"/><text x="' + (W - padR + 6) + '" y="' + (ly + 4) + '" fill="#fff" font-size="11" font-weight="600">' + usd(last) + "</text>";
  svg.setAttribute("viewBox", "0 0 " + W + " " + H);
  svg.innerHTML = out;
  box.querySelector(".cinfo").textContent = tr.length + " trades · last 60 min" + ((d.marks || []).length ? " · ▲▼ your / copied wallets' trades" : "");
  drawFeed(box, d.feed);
}
function startChart(el) {
  const box = el.querySelector("[data-chart]");
  if (!box) return;
  box.onclick = (e) => { const b = e.target.closest("[data-tf]"); if (!b) return; chartTf = +b.dataset.tf; try { localStorage.setItem("chartTf", chartTf); } catch {} drawChart(box); };
  drawChart(box);
  // stop once the chart is replaced or its dialog closed
  const timer = setInterval(() => (box.isConnected && box.offsetParent ? !document.hidden && drawChart(box) : clearInterval(timer)), 3000);
}

// "a wallet you copy bought this": who, when, for how much, and whether it still holds
const copiedLabel = (c) => !c ? "" : ' <span class="pill ' + (c.holds ? "ok" : "warn") + '" style="font-size:11px" title="' + esc(short(c.wallet) + " bought " + sol(c.sol, 2) + " SOL " + ago(c.t) + " ago" + (c.holds ? ", still holds" : ", sold since")) + '">' + short(c.wallet) + (c.holds ? " bought" : " bought · sold") + "</span>";
// how far below its high the token is; orange from 40%, like the check's "off high" warning
const offHigh = (t) => { const x = t.ath > 0 ? 1 - t.mcap / t.ath : 0; return '<td class="r' + (x >= 0.4 ? " warnc" : "") + '"' + (x >= 0.4 ? ' title="' + Math.round(x * 100) + '% below its high"' : "") + ">" + (x >= 0.4 ? "● " : "") + Math.round(x * 100) + "%</td>"; };
const tagsHtml = (tags) => (tags || []).map((t) => '<span class="tag ' + t + '">' + t + "</span>").join("");
function holdersTable(hs) {
  if (!hs || !hs.length) return '<div class="faint">No holders seen yet.</div>';
  return "<table><tbody>" + hs.map((h, i) => '<tr><td class="faint">' + (i + 1) + '</td><td><a class="mono" target="_blank" rel="noopener noreferrer" href="https://solscan.io/account/' + esc(h.wallet) + '">' + short(h.wallet) + "</a>" + tagsHtml(h.tags) + '</td><td class="r' + (h.pct >= 5 ? " down" : "") + '">' + h.pct.toFixed(1) + "%</td></tr>").join("") + "</tbody></table>" +
    '<div class="faint" style="margin-top:4px">From the trades the live feed saw. The pool and big wallets that never traded since we watched are not listed.</div>';
}
function drawFeed(box, feed) {
  const el = box.closest(".card, dialog, #chk")?.querySelector("[data-feed]") || document.querySelector("[data-feed]");
  if (!el) return;
  el.innerHTML = !feed || !feed.length ? '<div class="faint">No trades in the last hour.</div>' : "<table><tbody>" + feed.map((x) =>
    '<tr><td class="faint">' + ago(x.t) + '</td><td class="' + (x.buy ? "up" : "down") + '">' + (x.buy ? "buy" : "sell") + '</td><td class="r">' + sol(x.sol, 2) + '</td><td class="r mute">' + usd(x.mcap) + '</td><td><span class="mono">' + short(x.wallet) + "</span>" + tagsHtml(x.tags) + "</td></tr>").join("") + "</tbody></table>";
}

// red / green "safe to buy?" list (src/checklist.ts); grey = not known
function checklistBox(list) {
  if (!list || !list.length) return "";
  const bad = list.filter((c) => c.ok === false).length;
  return '<div class="cl"><span class="mute" style="font-size:12px;margin-right:6px">Checklist ' + (bad ? '<b class="down">' + bad + " failed</b>" : '<b class="up">passed</b>') + "</span>" +
    list.map((c) => '<span class="pill ' + (c.ok === true ? "ok" : c.ok === false ? "high" : "") + '" title="' + esc(c.detail) + '">' + (c.ok === null ? "? " : "") + esc(c.label) + "</span>").join("") +
    '<div class="faint" style="font-size:11.5px;margin-top:2px">Avoids bad coins only: in our tests no check picks winners. Hover a pill for details.</div></div>';
}
async function check(mint, el = $("#chk")) {
  el.innerHTML = '<div class="empty">Checking…</div>';
  const d = await api("/api/token?mint=" + encodeURIComponent(mint));
  if (d.error) { el.innerHTML = '<div class="verdict high">' + esc(d.error) + "</div>"; return; }
  const L = d.links || {}, url = (u) => /^https?:[/][/]/i.test(u) ? u : "https://" + u;
  const linkBtns = [L.twitter && ext(/^https?:/i.test(L.twitter) ? L.twitter : "https://x.com/" + encodeURIComponent(L.twitter.replace(/^@/, "")), "𝕏 Twitter", "btn sm"), L.telegram && ext(url(L.telegram), "Telegram", "btn sm"), L.website && ext(url(L.website), "Website", "btn sm")].filter(Boolean);
  const title = '<div class="tok" style="margin-top:16px">' + ava(d.symbol, d.mint) + '<div class="t"><b>' + esc(d.symbol || short(d.mint)) + '</b>' + copiedLabel(d.copied) + '<div class="sub">' + esc(d.name) + " · <span class=mono>" + short(d.mint) + "</span> " + copyBtn(d.mint) + "</div></div></div>" +
    (L.description ? '<div class="desc">' + esc(L.description) + "</div>" : "") + '<div class="links">' + (linkBtns.length ? linkBtns.join("") : '<span class="faint" style="font-size:12px">No X / Telegram / website in the token&#39;s metadata</span>') + "</div>";
  if (d.unknown) { el.innerHTML = title + '<div class="verdict warn">No trades seen in the last 24 hours. If it migrated, check again in a minute: its pool is followed now.</div><div style="display:flex;gap:8px;flex-wrap:wrap">' + sellBtns(d.mint) + "</div>" + buyRow(d.mint) + noteRow(d.mint); return; }
  const s = d.summary, lv = level(d.signals);
  const verdict = lv === "hot" ? '<div class="verdict high">⚠ High risk: ' + esc(d.signals.filter((x) => x.level === "high").map((x) => x.text).join(", ")) + "</div>"
    : lv ? '<div class="verdict warn">Caution: ' + esc(d.signals.map((x) => x.text).join(", ")) + "</div>" : '<div class="verdict ok">✓ No warning signs right now</div>';
  const st = (k, v) => '<div class="stat"><div class="k">' + k + '</div><div class="v">' + v + "</div></div>";
  el.innerHTML = title + verdict + checklistBox(d.checklist) +
    '<div class="stats">' + st("Market cap", usd(s.mcap)) + st("High", usd(s.ath)) + st("Curve", s.migrated ? "migrated" : Math.round(s.progress * 100) + "%") +
    st("5m / 1h", (s.change5m == null ? "—" : '<span class="' + cls(s.change5m) + '">' + sgn(s.change5m * 100, 0) + "%</span>") + " / " + (s.change1h == null ? "—" : '<span class="' + cls(s.change1h) + '">' + sgn(s.change1h * 100, 0) + "%</span>")) +
    st("Buy / sell 5m", '<span class="up">' + sol(s.buy5m, 1) + '</span> / <span class="down">' + sol(s.sell5m, 1) + "</span>") + st("Net 60s", '<span class="' + cls(s.net60s) + '">' + sgn(s.net60s, 2) + " SOL</span>") +
    st("Holders", s.holders) + st("Top 1 / top 10", Math.round(s.top1) + "% / " + Math.round(s.top10) + "%") +
    st("Dev", s.dev ? "holds " + s.dev.holdPct.toFixed(1) + "% · sold " + sol(s.dev.soldSol, 2) : '<span class="faint">launch not seen</span>') +
    st("Bundles", s.bundle ? s.bundle.wallets + " · " + s.bundle.launchPct.toFixed(0) + "% → " + s.bundle.holdPct.toFixed(0) + "%" : '<span class="faint">launch not seen</span>') +
    st("Smart wallets", s.smart.holding + " hold · " + s.smart.sold1h + " sold") + st("Age", s.ageMs == null ? "—" : dur(s.ageMs / 1000)) +
    st("Dump risk 5m", s.dumpRisk == null ? '<span class="faint">only for new curve tokens</span>' : '<span class="' + (s.dumpRisk >= 0.25 ? "down" : "") + '">' + Math.round(s.dumpRisk * 100) + "%</span> <span class=faint>(typical at this size " + (s.mcap >= 60 ? 40 : s.mcap >= 45 ? 7 : 1) + "%)</span>") +
    st("Staircase 1h", !s.stairs || !s.stairs.steps.length ? '<span class="faint">no steps</span>' : '<span class="' + (s.stairs.leadsSold || s.stairs.sold >= 2 ? "down" : "warnc") + '" title="' + esc(s.stairs.steps.map((x) => ago(x.t) + " ago: " + short(x.lead) + " " + sol(x.leadSol, 2) + " SOL + " + (x.buyers - 1) + " wallets, " + usd(x.from) + " → " + usd(x.to)).join("\\n")) + '">' +
      s.stairs.steps.length + " step" + (s.stairs.steps.length > 1 ? "s" : "") + " · " + s.stairs.wallets + " wallets hold " + s.stairs.holdPct.toFixed(1) + "% · " + s.stairs.sold + " sold" + (s.stairs.leadsSold ? " (whale!)" : "") + "</span>") + "</div>" +
    chartBox(d.mint) + '<div class="twocol"><div class="mini"><h3>Recent trades</h3><div class="feed" data-feed></div></div><div class="mini"><h3>Top holders</h3>' + holdersTable(d.holders) + "</div></div>" + buyRow(d.mint) + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px">' + sellBtns(d.mint) + "</div>" + noteRow(d.mint);
  startChart(el);
}
$("#checkf").onsubmit = (e) => { e.preventDefault(); const m = $("#mint").value.trim(); if (m) check(m); };

async function bot() {
  const d = await api("/api/bot");
  if (!d.ok) { $("#botv").innerHTML = '<div class="card"><div class="verdict high">' + esc(d.error) + "</div></div>"; return; }
  const strat = d.books.map((b) => {
    const pnl = b.equity - b.start, pct = Math.max(0, Math.min(100, (b.equity / b.start) * 50));
    return '<div class="card"><div style="display:flex;justify-content:space-between;align-items:center"><b>' + esc(b.name) + '</b><span class="pill">' + b.open + "/" + b.maxOpen + " open</span></div>" +
      '<div class="num" style="font-size:22px;font-weight:700;margin-top:6px">' + sol(b.equity) + ' <span class="faint" style="font-size:13px">SOL</span></div>' +
      '<div class="num ' + cls(pnl) + '" style="font-size:13px;font-weight:600">' + sgn(pnl) + " (" + sgn((pnl / b.start) * 100, 0) + '%)</div>' +
      '<div class="bar2"><i style="width:' + pct + "%;background:" + (pnl >= 0 ? "var(--up)" : "var(--down)") + '"></i></div>' +
      '<div class="mute" style="font-size:12px;margin-top:8px">' + b.stats.n + " trades · " + (b.stats.n ? Math.round(b.stats.winRate) + "% win" : "no trades") + "</div>" +
      (b.skips ? '<div class="faint" style="font-size:12px;margin-top:4px">' + b.launches + " launches · skipped: " + (Object.entries(b.skips).sort((x, y) => y[1] - x[1]).map(([k, n]) => esc(k) + " " + n).join(", ") || "none") + "</div>" : "") + "</div>";
  }).join("");
  const pos = d.positions.map((p) => "<tr><td>" + esc(p.strategy) + "</td><td><b>" + esc(p.symbol) + '</b></td><td class="r">' + sol(p.costSol) + '</td><td class="r">' + sol(p.valueSol) + '</td><td class="r ' + cls(p.pct) + '">' + sgn(p.pct, 0) + '%</td><td class="r mute">' + dur(p.holdSec) + "</td></tr>").join("");
  const tr = d.trades.map((t) => "<tr><td class=mute>" + ago(t.closedAt) + "</td><td>" + esc(t.strategy) + "</td><td><b>" + esc(t.symbol) + '</b></td><td class="r ' + cls(t.pnlSol) + '">' + sgn(t.pnlSol) + '</td><td class="r ' + cls(t.pnlPct) + '">' + sgn(t.pnlPct, 0) + '%</td><td class="mute">' + esc(t.exit) + "</td></tr>").join("");
  $("#botv").innerHTML = '<div class="head" style="margin:0"><h2>Paper bot</h2>' + (d.paused ? '<span class="pill warn">paused</span>' : '<span class="pill ok">running ' + dur(d.uptimeSec) + "</span>") + '</div><div class="mute" style="margin-top:-8px;font-size:13px">Simulated trades only, no real money.</div>' +
    '<div class="strat">' + strat + "</div>" +
    '<div class="card"><div class="head"><h2>Open positions</h2><span class="mute" style="font-size:12px">' + d.positions.length + "</span></div>" + (pos ? '<div class="scroll"><table><thead><tr><th>Strategy</th><th>Token</th><th class="r">Cost</th><th class="r">Value</th><th class="r">P&amp;L</th><th class="r">Held</th></tr></thead><tbody>' + pos + "</tbody></table></div>" : '<div class="empty">None.</div>') + "</div>" +
    '<div class="card"><div class="head"><h2>Last closed trades</h2></div><div class="scroll"><table><thead><tr><th>When</th><th>Strategy</th><th>Token</th><th class="r">P&amp;L SOL</th><th class="r">%</th><th>Exit</th></tr></thead><tbody>' + tr + "</tbody></table></div></div>";
}

// close the trading wallet's empty token accounts: their rent comes back as SOL
let emptyAcc = { n: 0, sol: 0 }, closing = false;
$("#closeempty").onclick = async () => {
  if (!emptyAcc.n || closing) return;
  if (!confirm("Close " + emptyAcc.n + " empty token account" + (emptyAcc.n === 1 ? "" : "s") + " and get ~" + sol(emptyAcc.sol, 3) + " SOL back? Tokens you hold are not touched.")) return;
  closing = true; $("#closeempty").classList.add("hidden");
  const x = await api("/api/close-empty", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch((e) => ({ error: e.message }));
  closing = false;
  alert(x.closed ? "Closed " + x.closed + " account" + (x.closed === 1 ? "" : "s") + ": +" + sol(x.sol, 4) + " SOL" + (x.error ? ". Then: " + x.error : "") : x.error || "Nothing to close");
  setTimeout(tick, 3000);
};

// sell every position of the trading wallet, one after another (the server does one trade at a time)
let sellable = [], sellingAll = false;
$("#sellall").onclick = async () => {
  const list = sellable.slice();
  if (!list.length || sellingAll) return;
  const total = list.reduce((a, p) => a + p.valueSol, 0);
  if (!confirm("Sell all " + list.length + " token" + (list.length === 1 ? "" : "s") + " (~" + sol(total) + " SOL) now, at market price?")) return;
  sellingAll = true; $("#sellall").classList.add("hidden");
  $("#dlgt").textContent = "Selling all"; $("#dlg").showModal();
  const rows = list.map((p) => ({ p, st: "waiting…" }));
  const draw = () => ($("#dlgb").innerHTML = '<div class="tq">' + rows.map((r) => '<div class="k">' + esc(r.p.symbol) + "</div><div>" + r.st + "</div>").join("") + "</div>");
  draw();
  for (const r of rows) {
    r.st = '<span class="mute">selling…</span>'; draw();
    const x = await api("/api/trade", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ side: "sell", mint: r.p.mint, amount: 100 }) }).catch((e) => ({ error: e.message }));
    const link = x.signature ? ' <a target="_blank" rel="noopener noreferrer" href="https://solscan.io/tx/' + esc(x.signature) + '">tx ↗</a>' : "";
    r.st = x.ok ? '<span class="up">sold for ~' + sol(x.sol, 4) + " SOL</span>" + link : '<span class="down">' + esc(x.error || "failed") + "</span>" + link;
    draw();
  }
  $("#dlgb").insertAdjacentHTML("beforeend", '<button class="btn" data-close style="width:100%">Done</button>');
  sellingAll = false; tick();
};

// buy from Positions: pick the token (or buy more of one held) and the amount, then the usual confirm step
const BUY_AMTS = [0.01, 0.02, 0.05, 0.1];
function lastBuyAmt() {
  let v = null;
  try { v = +localStorage.getItem("buyAmt"); } catch {}
  return v > 0 && v <= me.trade.maxBuySol ? v : Math.min(0.01, me.trade.maxBuySol);
}
const extraWallets = () => me.trade.extraWallets || [];
function lastMulti(side) {
  try { return localStorage.getItem(side === "sell" ? "sellMulti" : "buyMulti") === "1"; } catch { return false; }
}
// sell window: sell from every wallet that holds the token, or only from the trading wallet
const sellMultiBox = (on) => extraWallets().length ? '<label class="chk" style="margin-top:12px"><input type="checkbox" id="t-multi"' + (on ? " checked" : "") + "> Sell from all my wallets that hold it (" + (1 + extraWallets().length) + " saved)</label>" : "";
function bindSellMulti(mint, amount) {
  const box = $("#t-multi");
  if (box) box.onchange = () => { try { localStorage.setItem("sellMulti", box.checked ? "1" : "0"); } catch {} openTrade("sell", mint, amount, box.checked); };
}
function buyDialog(mint, symbol) {
  $("#dlgt").textContent = mint ? "Buy more " + (symbol || short(mint)) : "Buy a token";
  if (!$("#dlg").open) $("#dlg").showModal();
  const chips = BUY_AMTS.filter((a) => a <= me.trade.maxBuySol).map((a) => '<button class="btn sm ghost" data-amt="' + a + '">' + a + "</button>").join("");
  $("#dlgb").innerHTML = '<div class="buyform">' +
    (mint ? '<div class="mono faint" style="font-size:12px;overflow-wrap:anywhere">' + esc(mint) + '</div><input type="hidden" id="b-mint" value="' + esc(mint) + '">'
      : '<label>Token address<input id="b-mint" placeholder="Paste the token mint" autocomplete="off" spellcheck="false"></label>') +
    '<label>Amount (SOL)<input id="b-amt" type="number" min="0.001" step="0.01" max="' + me.trade.maxBuySol + '" value="' + lastBuyAmt() + '"></label>' +
    '<div class="chips">' + chips + '<span class="faint" style="font-size:12px">max ' + me.trade.maxBuySol + " SOL per buy (Settings)</span></div>" +
    (extraWallets().length ? '<label class="chk"><input type="checkbox" id="b-multi"' + (lastMulti("buy") ? " checked" : "") + "> Buy from all " + (1 + extraWallets().length) + ' wallets <span class="faint">(the amount is per wallet)</span></label>' : "") +
    '<div id="b-err" class="down" style="font-size:13px"></div>' +
    '<div style="display:flex;gap:8px"><button class="btn primary" data-buyquote style="flex:1">Get price</button><button class="btn" data-close>Cancel</button></div></div>';
  $("#dlgb").querySelectorAll("input").forEach((i) => (i.onkeydown = (e) => { if (e.key === "Enter") buyQuote(); }));
  (mint ? $("#b-amt") : $("#b-mint")).focus();
}
function buyQuote() {
  const mint = $("#b-mint").value.trim(), amt = +$("#b-amt").value;
  const err = !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) ? "That is not a token address." : !(amt > 0) ? "Enter an amount." : amt > me.trade.maxBuySol ? "More than your max per buy (" + me.trade.maxBuySol + " SOL). Change it in Settings." : "";
  if (err) { $("#b-err").textContent = err; return; }
  const multi = !!$("#b-multi")?.checked;
  try { localStorage.setItem("buyAmt", String(amt)); localStorage.setItem("buyMulti", multi ? "1" : "0"); } catch {}
  openTrade("buy", mint, amt, multi);
}

// step 1: a fresh quote to confirm; step 2: the server quotes again, signs and sends
let pending = null;
async function openTrade(side, mint, amount, multi) {
  if (side === "sell" && multi === undefined) multi = extraWallets().length > 0 && lastMulti("sell");
  multi = !!multi && extraWallets().length > 0;
  pending = { side, mint, amount, multi };
  const n = multi ? 1 + extraWallets().length : 1;
  $("#dlgt").textContent = side === "buy" ? "Confirm buy" : "Confirm sell";
  if (!$("#dlg").open) $("#dlg").showModal();
  const el = $("#dlgb");
  if (side === "sell" && multi) {
    // the wallets hold different amounts: no single price to show; each wallet's sell is priced when sent
    el.innerHTML = '<div class="mono faint" style="margin-top:12px;font-size:12px;overflow-wrap:anywhere">' + esc(mint) + "</div>" +
      '<div class="tq"><div class="k">You sell</div><div><b>' + amount + "%</b> from each wallet that holds it</div>" + '<div class="k">Slippage</div><div>' + me.trade.slippagePct + "%</div></div>" +
      sellMultiBox(true) +
      '<div style="display:flex;gap:8px;margin-top:14px"><button class="btn sell" data-confirm style="flex:1">Sell now</button><button class="btn" data-close>Cancel</button></div>';
    bindSellMulti(mint, amount);
    return;
  }
  el.innerHTML = '<div class="empty">Getting a price…</div>';
  const q = await api("/api/quote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(pending) });
  if (q.error) { el.innerHTML = '<div class="verdict high" style="margin-top:14px">' + esc(q.error) + "</div>" + (side === "sell" ? sellMultiBox(false) : ""); bindSellMulti(mint, amount); return; }
  const tok = (raw) => fmtK(Number(raw) / 1e6);
  const row = (k, v) => '<div class="k">' + k + "</div><div>" + v + "</div>";
  const what = side === "buy" ? row(n > 1 ? "Each wallet pays" : "You pay", "<b>" + sol(Number(q.inAmount) / 1e9, 4) + " SOL</b> " + solUsd(Number(q.inAmount) / 1e9)) + row("You get", "~" + tok(q.outAmount) + " tokens (at least " + tok(q.minOut) + ")")
    : row("You sell", "<b>" + amount + "%</b> · " + tok(q.inAmount) + " tokens") + row("You get", "<b>~" + sol(Number(q.outAmount) / 1e9, 4) + " SOL</b> " + solUsd(Number(q.outAmount) / 1e9) + " (at least " + sol(Number(q.minOut) / 1e9, 4) + ")");
  el.innerHTML = '<div class="mono faint" style="margin-top:12px;font-size:12px;overflow-wrap:anywhere">' + esc(mint) + "</div>" +
    '<div class="tq">' + what + row("Price impact", (q.impactPct >= 5 ? '<span class="down">' : "<span>") + q.impactPct.toFixed(1) + "%</span>") + row("Route", esc(q.route || "—")) +
    row("Slippage", me.trade.slippagePct + "%") + (n > 1 ? row("Wallets", n + " × " + amount + " SOL = <b>" + sol(n * amount, 4) + " SOL</b>") : row("Wallet", short(me.trade.wallet))) + "</div>" +
    (side === "buy" ? '<div data-cl></div>' : "") +
    '<div class="faint" style="font-size:12px">The price is checked again when you confirm. Network fee up to ~0.001 SOL.</div>' + (side === "sell" ? sellMultiBox(false) : "") +
    '<div style="display:flex;gap:8px;margin-top:14px"><button class="btn ' + (side === "buy" ? "primary" : "sell") + '" data-confirm style="flex:1">' + (side === "buy" ? "Buy now" : "Sell now") + '</button><button class="btn" data-close>Cancel</button></div>';
  if (side === "sell") bindSellMulti(mint, amount);
  if (side === "buy") api("/api/token?mint=" + encodeURIComponent(mint)).then((d) => { const box = $("#dlgb [data-cl]"); if (box && d.checklist) box.innerHTML = checklistBox(d.checklist); }).catch(() => {});
}
async function runTrade(btn) {
  if (!pending) return;
  btn.disabled = true; btn.textContent = "Sending…";
  const p = pending; pending = null;
  const r = await api("/api/trade", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(p) }).catch((e) => ({ error: e.message }));
  if (r.results) {
    const ok = r.results.filter((x) => x.ok).length;
    $("#dlgb").innerHTML = '<div class="verdict ' + (ok === r.results.length ? "ok" : ok ? "warn" : "high") + '" style="margin-top:14px">' + (p.side === "buy" ? "Bought with " : "Sold from ") + ok + " of " + r.results.length + " wallets.</div>" +
      '<div class="tq">' + r.results.map((x) => '<div class="k mono">' + short(x.wallet) + "</div><div>" + (x.ok ? "✓ " + sol(x.sol, 4) + " SOL" : '<span class="down">' + esc(x.error || "failed") + "</span>") +
        (x.signature ? ' <a target="_blank" rel="noopener noreferrer" href="https://solscan.io/tx/' + esc(x.signature) + '">↗</a>' : "") + "</div>").join("") + "</div>";
    toast({ level: ok ? "ok" : "high", symbol: p.side === "buy" ? "Buy" : "Sell", text: ok + " of " + r.results.length + " wallets confirmed" });
    tick();
    return;
  }
  const link = r.signature ? ' <a target="_blank" rel="noopener noreferrer" href="https://solscan.io/tx/' + esc(r.signature) + '">View on Solscan ↗</a>' : "";
  $("#dlgb").innerHTML = r.ok
    ? '<div class="verdict ok" style="margin-top:14px">✓ ' + (p.side === "buy" ? "Bought for " + sol(r.sol, 4) + " SOL" : "Sold for ~" + sol(r.sol, 4) + " SOL") + "." + link + "</div>"
    : '<div class="verdict high" style="margin-top:14px">' + esc(r.error || "Trade failed") + "." + link + "</div>";
  toast({ level: r.ok ? "ok" : "high", symbol: p.side === "buy" ? "Buy" : "Sell", text: r.ok ? "confirmed" : r.error || "failed" });
  tick();
}

function fillSettings() {
  $("#s-w").value = me.settings.wallets.join("\\n");
  $("#s-c").value = me.settings.copied.join("\\n");
  $("#s-t").value = me.settings.tgChatId || "";
  $("#s-g").value = "";
  $("#s-g").placeholder = me.gmgn.set ? "Key " + me.gmgn.hint + " saved. Paste a new one to replace it" : "Paste your GMGN API key";
  $("#g-rm").classList.toggle("hidden", !me.gmgn.set);
  $("#g-new").href = me.gmgn.createUrl;
  $("#s-k").value = "";
  $("#s-k").placeholder = me.trade.wallet ? "Key for " + short(me.trade.wallet) + " saved. Paste a new one to replace it" : "Paste the private key";
  $("#k-rm").classList.toggle("hidden", !me.trade.wallet);
  $("#s-xk").value = "";
  $("#s-xk").placeholder = extraWallets().length ? "Paste keys to replace the saved ones" : "Paste private keys, one per line";
  $("#xk-list").textContent = extraWallets().length ? extraWallets().length + " saved: " + extraWallets().map(short).join(", ") : "";
  $("#xk-rm").classList.toggle("hidden", !extraWallets().length);
  const on = !!me.trade.wallet && me.trade.enabled;
  $("#k-st").className = "pill " + (on ? "ok" : me.trade.wallet ? "warn" : "");
  $("#k-st").textContent = on ? "on · " + short(me.trade.wallet) : me.trade.wallet ? "off · key saved" : "off · no key";
  $("#k-on").checked = on;
  $("#k-on").disabled = !me.trade.wallet;
  $("#s-mb").value = me.trade.maxBuySol;
  const auto = on && me.trade.auto;
  $("#a-on").checked = auto;
  $("#a-on").disabled = !on;
  $("#a-st").className = "pill " + (auto ? "ok" : "");
  $("#a-st").textContent = auto ? "on · " + me.trade.autoSol + " SOL" : on ? "off" : "trading is off";
  const follow = on && me.trade.followSells;
  $("#a-follow").checked = follow;
  $("#a-follow").disabled = !on;
  $("#f-st").className = "pill " + (follow ? "ok" : "");
  $("#f-st").textContent = follow ? "on" : on ? "off" : "trading is off";
  $("#a-sol").value = me.trade.autoSol;
  $("#a-cap").value = me.trade.dailyCapSol;
  $("#a-risk").checked = me.trade.skipRisky;
  $("#a-cl").checked = me.trade.checklist;
  $("#a-hold").value = me.trade.minHolders;
  const xr = me.trade.exitRule;
  $("#x-w").value = xr.wallets.join("\\n"); $("#x-steps").innerHTML = ""; xr.steps.forEach((x) => addExitStep(x.x, x.pct)); $("#x-s").value = xr.stopPct; $("#x-e").checked = !!xr.restAtEntry;
  const xOn = xr.wallets.length && (xr.steps.length || xr.stopPct > 0);
  $("#x-st").className = "pill " + (xOn ? "ok" : "");
  $("#x-st").textContent = xOn ? xr.wallets.length + " wallet" + (xr.wallets.length === 1 ? "" : "s") : "off";
  $("#a-today").textContent = "Today: " + me.trade.today.buys + " buy" + (me.trade.today.buys === 1 ? "" : "s") + " · " + sol(me.trade.today.spent) + " of " + me.trade.dailyCapSol + " SOL";
  $("#s-sl").value = me.trade.slippagePct;
  $("#s-tip").value = String(me.trade.senderTip || 0);
  $("#posnote").textContent = on ? "Sell buttons trade right here with " + short(me.trade.wallet) + ", after you confirm." + (auto ? " Auto-buy is on." : "") + (me.trade.followSells ? " Following copied wallet sells." : "") : "“Sell” opens the token on GMGN. " + (me.trade.wallet ? "Trading on this site is turned off in Settings." : "To sell from this site, add your trading wallet’s key in Settings.");
}
function addExitStep(x, pct) {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;gap:8px;align-items:center;margin-bottom:8px;flex-wrap:wrap";
  row.innerHTML = '<span class="mute" style="font-size:13px">At</span><input data-x type="number" min="1.01" step="0.1" style="max-width:90px"><span class="mute" style="font-size:13px">x sell</span><input data-p type="number" min="1" max="100" step="1" style="max-width:90px"><span class="mute" style="font-size:13px">%</span><button type="button" class="btn ghost sm">Remove</button>';
  row.querySelector("[data-x]").value = x ?? "";
  row.querySelector("[data-p]").value = pct ?? "";
  row.querySelector("button").onclick = () => row.remove();
  $("#x-steps").appendChild(row);
}
// rows left empty are not steps
function exitSteps() {
  return [...$("#x-steps").children].map((r) => ({ x: r.querySelector("[data-x]").value, pct: r.querySelector("[data-p]").value })).filter((s) => s.x !== "" || s.pct !== "").map((s) => ({ x: +s.x, pct: +s.pct }));
}
async function saveSettings(extra) {
  $("#setmsg").innerHTML = '<span class="mute">Saving…</span>';
  const r = await api("/api/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(Object.assign({ wallets: $("#s-w").value, copied: $("#s-c").value, tgChatId: $("#s-t").value, gmgnKey: $("#s-g").value, tradeKey: $("#s-k").value, tradeExtraKeys: $("#s-xk").value, maxBuySol: +$("#s-mb").value, slippagePct: +$("#s-sl").value, senderTip: +$("#s-tip").value,
    autoSol: +$("#a-sol").value, dailyCapSol: +$("#a-cap").value, skipRisky: $("#a-risk").checked, checklist: $("#a-cl").checked, minHolders: +$("#a-hold").value, followSells: $("#a-follow").checked,
    exitWallets: $("#x-w").value, exitSteps: exitSteps(), exitStopPct: +$("#x-s").value, exitRestAtEntry: $("#x-e").checked }, extra)) });
  if (r.error) {
    $("#setmsg").innerHTML = '<span class="pill high">' + esc(r.error) + "</span>";
    // nothing was saved: the switches go back to what is saved, and the wrong field gets the focus
    const on = !!me.trade.wallet && me.trade.enabled;
    $("#k-on").checked = on; $("#a-on").checked = on && me.trade.auto; $("#a-follow").checked = on && me.trade.followSells;
    if (r.field && $("#" + r.field)) $("#" + r.field).focus();
    return;
  }
  me.settings = r.settings; me.gmgn = r.gmgn; me.trade = r.trade; fillSettings();
  $("#setmsg").innerHTML = r.warning ? '<span class="pill warn">' + esc(r.warning) + "</span>" : '<span class="pill ok">Saved. Balances load within a minute.</span>';
}
$("#g-rm").onclick = () => { if (confirm("Remove your GMGN API key from this site?")) saveSettings({ gmgnKey: "", gmgnRemove: true }); };
$("#a-on").onchange = () => {
  if ($("#a-on").checked && !confirm("Turn auto-buy on? The site will spend " + $("#a-sol").value + " SOL each time a wallet you copy buys a new token, up to " + $("#a-cap").value + " SOL a day. Turn GMGN copy trade off first.")) { $("#a-on").checked = false; return; }
  saveSettings({ auto: $("#a-on").checked });
};
$("#a-follow").onchange = () => {
  if ($("#a-follow").checked && !confirm("Turn auto-sell on? When a wallet you copy sells a token you hold, the site sells the same part of yours right away.")) { $("#a-follow").checked = false; return; }
  saveSettings({ followSells: $("#a-follow").checked });
};
$("#x-add").onclick = () => addExitStep();
$("#k-on").onchange = () => saveSettings({ tradeEnabled: $("#k-on").checked });
$("#xk-rm").onclick = () => { if (confirm("Remove the extra buy wallets' keys from this site?")) saveSettings({ tradeExtraKeys: "", tradeExtraRemove: true }); };
$("#k-rm").onclick = () => { if (confirm("Remove the trading key from this site? Trading turns off.")) saveSettings({ tradeKey: "", tradeRemove: true }); };
$("#pwf").onsubmit = async (e) => {
  e.preventDefault();
  const msg = (c, t) => ($("#pwmsg").innerHTML = '<span class="pill ' + c + '">' + esc(t) + "</span>");
  if ($("#pw-n").value !== $("#pw-r").value) return msg("high", "The new passwords do not match");
  if ($("#pw-n").value.length < 10) return msg("high", "At least 10 characters");
  msg("", "Saving…");
  const r = await api("/api/password", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ current: $("#pw-c").value, next: $("#pw-n").value }) });
  if (r.error) return msg("high", r.error);
  for (const id of ["#pw-c", "#pw-n", "#pw-r"]) $(id).value = "";
  msg("ok", "Password changed");
};
$("#setf").onsubmit = (e) => { e.preventDefault(); saveSettings({}); };

let busy = false, again = false;
async function tick() {
  if (!me) return;
  if (busy) { again = true; return; } // e.g. a tab switch during a refresh: redraw right after it
  busy = true;
  try {
    if (tab === "positions") await positions();
    else {
      // alerts keep coming on the other tabs too
      const d = await api("/api/positions?since=" + lastAlert); onAlerts(d.alerts); firstLoad = false;
      if (tab === "wallets") await wallets();
      else if (tab === "bot") await bot();
      else if (tab === "check") await Promise.all([tokenList(), notes()]);
    }
    setLive(true);
  } catch (e) { console.warn(e); setLive(false); }
  busy = false;
  if (again) { again = false; tick(); }
}
(async () => {
  me = await api("/api/me");
  $("#who").textContent = me.user;
  $("#ava").textContent = me.user.slice(0, 1);
  setSound(); fillSettings();
  if (!me.settings.wallets.length) show("settings"); else tick();
  setInterval(tick, 3000);
})();
</script></body></html>`;
