import { createHash } from 'node:crypto';
import { condominio } from '../perfil.js';

/** CSS e JS do painel, servidos em /static com cache longo (o nome leva o hash do conteúdo). */

export const CSS = String.raw`
:root{
  --bg:#f4f4f8;--surface:#ffffff;--surface-2:#f8f8fb;--ink:#17161d;--muted:#6c6a7a;--line:#e6e5ee;
  --accent:#6d4cff;--accent-2:#8f73ff;--accent-ink:#fff;--accent-soft:#efebff;
  --ok:#14915f;--ok-soft:#e3f6ee;--warn:#c2571a;--warn-soft:#fdeee4;--danger:#d33a4a;
  --side:#15131f;--side-ink:#cfcbe3;--side-muted:#8a85a6;--side-hover:#221f31;--side-active:#2c2840;
  --bubble-in:#ffffff;--bubble-out:#ece7ff;--bubble-bot:#f1f0f6;--chat-bg:#f0eff5;
  --radius:14px;--shadow:0 1px 2px rgba(20,18,40,.05),0 6px 20px rgba(20,18,40,.06);
  --tabbar:64px;
}
@media (prefers-color-scheme:dark){:root{
  --bg:#0f0e15;--surface:#18171f;--surface-2:#1e1c27;--ink:#ecebf3;--muted:#9c98b0;--line:#2b2938;
  --accent:#8f73ff;--accent-2:#a892ff;--accent-ink:#120f1f;--accent-soft:#251f40;
  --ok:#3ccb8f;--ok-soft:#173528;--warn:#f0995f;--warn-soft:#3a2418;--danger:#ff6b7a;
  --side:#0b0a10;--side-hover:#17151f;--side-active:#211e2e;
  --bubble-in:#1e1c27;--bubble-out:#2c2450;--bubble-bot:#232130;--chat-bg:#13121a;
  --shadow:0 1px 2px rgba(0,0,0,.3),0 6px 20px rgba(0,0,0,.25);
}}
*{box-sizing:border-box}html,body{height:100%}html{touch-action:manipulation;-webkit-text-size-adjust:100%}
body{margin:0;font:14px/1.5 Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--ink);-webkit-font-smoothing:antialiased}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
svg.i{width:18px;height:18px;flex:none;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
h1{font-size:20px;margin:0;letter-spacing:-.01em}h2{font-size:15px;margin:0 0 12px}h3{font-size:11px;margin:18px 0 8px;color:var(--muted);font-weight:600;text-transform:uppercase;letter-spacing:.06em}
.muted{color:var(--muted)}small{font-size:12px}
input,select,textarea{font:inherit;padding:9px 11px;border-radius:10px;border:1px solid var(--line);background:var(--surface);color:var(--ink);width:100%;outline:none;transition:border-color .15s,box-shadow .15s}
input:focus,select:focus,textarea:focus{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
@media (max-width:860px){input,select,textarea{font-size:16px}}
textarea{min-height:72px;resize:vertical}label{display:block;font-size:12px;font-weight:500;color:var(--muted);margin:12px 0 5px}
input[type=color]{padding:3px;width:42px;height:38px}input[type=file]{padding:7px}
[hidden]{display:none!important}
.btn,button{font:inherit;font-weight:600;padding:8px 14px;border-radius:10px;border:1px solid transparent;background:var(--accent);color:var(--accent-ink);cursor:pointer;display:inline-flex;align-items:center;gap:6px;white-space:nowrap;text-decoration:none!important;transition:filter .15s,background .15s}
.btn:hover,button:hover{filter:brightness(1.07)}button:disabled{opacity:.45;cursor:default}
.btn.sec,button.sec{background:var(--surface);color:var(--ink);border-color:var(--line)}.btn.sec:hover,button.sec:hover{background:var(--surface-2)}
button.ghost,.btn.ghost{background:transparent;color:var(--muted);border-color:transparent}button.ghost:hover{background:var(--surface-2);color:var(--ink)}
button.danger{background:transparent;color:var(--danger);border-color:color-mix(in srgb,var(--danger) 40%,transparent)}
button.sm,.btn.sm{padding:5px 10px;font-size:12px;border-radius:8px}button.icon{padding:7px}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.grow{flex:1;min-width:0}.right{margin-left:auto}
.stack>*+*{margin-top:16px}
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:18px;box-shadow:var(--shadow)}
.chip{display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:500;padding:2px 8px;border-radius:99px;background:var(--surface-2);border:1px solid var(--line);color:var(--muted);margin:3px 3px 0 0;white-space:nowrap}
.chip.bot{background:var(--warn-soft);border-color:transparent;color:var(--warn)}.chip.bloq{background:color-mix(in srgb,var(--danger) 15%,transparent);border-color:transparent;color:var(--danger)}.chip.ok{background:var(--ok-soft);border-color:transparent;color:var(--ok)}
.badge{min-width:20px;height:20px;padding:0 6px;border-radius:99px;background:var(--accent);color:var(--accent-ink);font-size:11px;font-weight:700;display:inline-flex;align-items:center;justify-content:center}
.flash{padding:10px 14px;border-radius:10px;margin:0 0 14px;font-weight:500;display:flex;gap:8px;align-items:center}
.flash.erro{background:var(--warn-soft);color:var(--warn)}.flash.ok{background:var(--ok-soft);color:var(--ok)}
.empty{margin:auto;color:var(--muted);text-align:center;padding:40px 20px}.empty svg.i{width:40px;height:40px;opacity:.4;display:block;margin:0 auto 10px}
.av{width:38px;height:38px;border-radius:50%;flex:none;display:inline-flex;align-items:center;justify-content:center;font-weight:700;font-size:14px;color:#fff;background:hsl(var(--h,260) 55% 55%)}
.av.sm{width:28px;height:28px;font-size:11px}
.plogo{width:22px;height:22px;border-radius:6px;flex:none;object-fit:cover;display:inline-flex;align-items:center;justify-content:center;font-size:11px;font-weight:800;color:#fff;background:var(--c,#6d4cff)}
.plogo.lg{width:40px;height:40px;border-radius:10px;font-size:17px}.plogo.xs{width:16px;height:16px;border-radius:4px;font-size:9px}

/* ---------- estrutura: menu lateral + conteúdo ---------- */
.app{display:grid;grid-template-columns:248px 1fr;height:100vh;height:100dvh}
.side{background:var(--side);color:var(--side-ink);display:flex;flex-direction:column;min-height:0;padding:14px 10px}
.brand{display:flex;align-items:center;gap:10px;padding:6px 10px 18px;color:#fff;font-weight:700;font-size:16px;text-decoration:none!important}
.brand .mark{width:34px;height:34px;border-radius:10px;background:linear-gradient(135deg,var(--accent),#c04cff);display:flex;align-items:center;justify-content:center;font-weight:800;letter-spacing:-.04em;color:#fff}
.brand small{display:block;font-size:11px;color:var(--side-muted);font-weight:500}
.nav{display:flex;flex-direction:column;gap:2px;overflow:auto;flex:1}
.nav a{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:10px;color:var(--side-ink);text-decoration:none!important;font-weight:500}
.nav a:hover{background:var(--side-hover)}.nav a.on{background:var(--side-active);color:#fff}
.nav a .badge{margin-left:auto}.nav .sec-title{font-size:11px;text-transform:uppercase;letter-spacing:.07em;color:var(--side-muted);padding:16px 10px 6px;font-weight:600}
.nav a .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.me{border-top:1px solid #ffffff14;padding:12px 6px 0;display:flex;align-items:center;gap:10px}
.me .who{flex:1;min-width:0;font-size:13px}.me .who b{display:block;color:#fff;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.me .who span{color:var(--side-muted);font-size:12px}
.me button{background:transparent;color:var(--side-muted);padding:7px}.me button:hover{background:var(--side-hover);color:#fff}
.content{display:flex;flex-direction:column;min-width:0;min-height:0}
.top{display:flex;align-items:center;gap:12px;padding:14px 24px;border-bottom:1px solid var(--line);background:var(--surface);min-height:64px}
.top .back{display:none}
.page{flex:1;min-height:0;overflow:auto;padding:24px}.page.full{padding:0;overflow:hidden;display:flex;flex-direction:column}
.wrap{max-width:1080px;margin:0 auto}
.tabbar{display:none}

/* ---------- abas ---------- */
.tabs{display:flex;gap:4px;border-bottom:1px solid var(--line);margin-bottom:20px;overflow-x:auto;scrollbar-width:none}
.tabs a{padding:10px 14px;color:var(--muted);font-weight:600;border-bottom:2px solid transparent;margin-bottom:-1px;white-space:nowrap;display:flex;gap:8px;align-items:center;text-decoration:none!important}
.tabs a.on{color:var(--ink);border-color:var(--accent)}.tabs a:hover{color:var(--ink)}

/* ---------- início ---------- */
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:14px}
.stat{padding:16px 18px}.stat .k{color:var(--muted);font-size:12px;font-weight:600}.stat .v{font-size:26px;font-weight:700;letter-spacing:-.02em;margin-top:4px}
.pgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:14px}
.pcard{display:block;color:var(--ink);text-decoration:none!important;transition:transform .15s,box-shadow .15s}.pcard:hover{transform:translateY(-2px)}
.bar{height:8px;border-radius:99px;background:var(--surface-2);overflow:hidden;display:flex;margin-top:12px}.bar i{display:block;height:100%}
.list-simple a{display:flex;gap:12px;align-items:center;padding:10px 4px;border-top:1px solid var(--line);color:var(--ink);text-decoration:none!important}.list-simple a:first-child{border-top:0}

/* ---------- conversas ---------- */
.inbox{display:grid;grid-template-columns:340px 1fr 330px;flex:1;min-height:0}
.inbox>section{min-height:0;min-width:0;display:flex;flex-direction:column}
.listcol{border-right:1px solid var(--line);background:var(--surface)}
.filters{padding:12px;display:flex;flex-direction:column;gap:8px;border-bottom:1px solid var(--line)}
.search{position:relative}.search svg.i{position:absolute;left:11px;top:50%;transform:translateY(-50%);color:var(--muted);width:16px;height:16px}.search input{padding-left:34px}
.pills{display:flex;gap:6px;flex-wrap:wrap}.projsel{padding:6px 10px;font-size:13px;border-radius:10px}.pills a{padding:5px 11px;border-radius:99px;border:1px solid var(--line);color:var(--muted);font-size:12px;font-weight:600;white-space:nowrap;display:flex;gap:6px;align-items:center;text-decoration:none!important}
.pills a.on{background:var(--ink);color:var(--surface);border-color:var(--ink)}
.list{overflow:auto;flex:1}
.item{display:flex;gap:11px;padding:12px 14px;border-bottom:1px solid var(--line);color:var(--ink);text-decoration:none!important;align-items:flex-start}
.item:hover{background:var(--surface-2)}.item.on{background:var(--accent-soft)}
.item .body{flex:1;min-width:0}.item .l1{display:flex;gap:8px;align-items:baseline}.item .name{font-weight:600;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.item .prev{color:var(--muted);font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}.item .l2{display:flex;gap:8px;align-items:center}
.item.unread .name,.item.unread .prev{color:var(--ink);font-weight:700}
.item.pedido{background:color-mix(in srgb,#f07a1a 10%,var(--surface));box-shadow:inset 4px 0 0 #f07a1a}.item.pedido.on{background:color-mix(in srgb,#f07a1a 18%,var(--surface))}
.chip.pedido{background:#f07a1a;border-color:transparent;color:#fff;font-weight:700}
.pedidobar{display:flex;gap:10px;align-items:flex-start;padding:10px 16px;background:#f07a1a;color:#fff;font-size:14px;line-height:1.35}.pedidobar b{color:#fff}
.chatcol{background:var(--chat-bg)}
.chathead{padding:10px 16px;border-bottom:1px solid var(--line);background:var(--surface);display:flex;align-items:center;gap:12px;min-height:62px}
.chathead .t{flex:1;min-width:0}.chathead .t b{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.janela{display:flex;gap:4px;flex-wrap:wrap;margin-top:2px}.janela .chip{margin:0}
.msgs{flex:1;overflow:auto;padding:18px 6%;display:flex;flex-direction:column;gap:4px}
.day{align-self:center;font-size:11px;font-weight:600;color:var(--muted);background:var(--surface);border:1px solid var(--line);border-radius:99px;padding:2px 10px;margin:10px 0}
.msg{max-width:min(78%,560px);padding:8px 12px 6px;border-radius:14px;background:var(--bubble-in);box-shadow:0 1px 1px rgba(0,0,0,.05);white-space:pre-wrap;word-wrap:break-word;align-self:flex-start;border-top-left-radius:4px}
.msg.saida{align-self:flex-end;background:var(--bubble-out);border-top-left-radius:14px;border-top-right-radius:4px}
.msg.automacao{align-self:flex-end;background:var(--bubble-bot);border:1px dashed var(--line);border-top-left-radius:14px;border-top-right-radius:4px}
.msg .meta{display:flex;gap:6px;justify-content:flex-end;color:var(--muted);font-size:11px;margin-top:2px}
.msg img,.msg video{max-width:100%;border-radius:10px;display:block;margin-bottom:4px}.msg audio{max-width:100%}
.msg.failed{box-shadow:0 0 0 1px var(--danger)}.msg .err{color:var(--danger);font-size:11px}
.compose{padding:10px 14px;border-top:1px solid var(--line);background:var(--surface)}
.compose form{display:flex;gap:8px;align-items:flex-end}
.ctabs{display:flex;gap:4px;margin-bottom:8px}.ctabs button{background:transparent;color:var(--muted);border:0;padding:4px 10px;font-size:12px;border-radius:8px}.ctabs button.on{background:var(--surface-2);color:var(--ink)}.ctabs button svg.i{width:14px;height:14px}
.msg.nota{align-self:center;max-width:min(90%,620px);background:#fff6d6;color:#5b4a12;border:1px solid #f1df9a;border-radius:12px}.msg.nota .nh{font-size:11px;font-weight:700;margin-bottom:2px;display:flex;gap:4px;align-items:center}.msg.nota .meta{color:#8a7a3e}
.notaform textarea{background:#fffbea;color:#3d3210}.notaform textarea::placeholder{color:#9a8a50}.msg.nota .nh .link{margin-left:auto;background:none;border:0;padding:0 0 0 10px;color:inherit;font:inherit;font-weight:600;display:inline-flex;gap:3px;align-items:center;cursor:pointer;opacity:.75}.msg.nota .nh .link:hover{opacity:1}.msg.nota textarea{width:100%;min-height:60px;margin:4px 0;background:#fffdf3;color:#3d3210;border-color:#e5d38a}.msg.nota .acts{display:flex;gap:6px;justify-content:flex-end}.tplform{display:flex;flex-direction:column;gap:8px}.tplvars{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:8px}.tplvars label{font-size:12px;color:var(--muted);margin:0}.tplprev{white-space:pre-wrap;background:var(--bubble-out);border-radius:12px;padding:8px 12px;font-size:14px;align-self:flex-end;max-width:min(90%,520px)}.check{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap;margin:8px 0;font-size:14px}.check input{width:auto}.check small{flex-basis:100%;padding-left:24px;margin-top:-4px}.msg.pending{opacity:.7}.msg.typing>span{display:inline-block;width:7px;height:7px;margin:4px 2px 2px;border-radius:50%;background:var(--muted);animation:dig 1.2s infinite ease-in-out}.msg.typing>span:nth-child(2){animation-delay:.15s}.msg.typing>span:nth-child(3){animation-delay:.3s}@keyframes dig{0%,60%,100%{opacity:.3;transform:translateY(0)}30%{opacity:1;transform:translateY(-3px)}}.msg.pending .meta::after{content:' 🕓'}button.send.nota{background:#d9a400;color:#fff}.compose textarea{min-height:44px;max-height:180px;border-radius:22px;padding:11px 16px}
.compose .attach{position:relative;overflow:hidden}.compose .attach input{position:absolute;inset:0;opacity:0;cursor:pointer}
.compose .rec{display:none;flex:1;align-items:center;gap:10px;min-height:44px;padding:0 0 0 4px;border-radius:22px;background:var(--surface-2)}
#envio.gravando .rec{display:flex}#envio.gravando .attach,#envio.gravando textarea,#envio.gravando #envio-btn{display:none}
#envio.travado #mic,#envio:not(.travado) #rec-send{display:none}
.rec .dot{width:10px;height:10px;border-radius:50%;background:var(--danger);animation:recp 1s infinite}@keyframes recp{50%{opacity:.25}}
#mic{touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;transition:transform .15s,background .15s}#envio.gravando #mic{background:var(--danger);color:#fff;transform:scale(1.2)}
.cartao{display:flex;flex-direction:column;gap:4px;min-width:220px;white-space:normal}.cartao form{margin-top:6px}.cartao div{display:flex;gap:6px;align-items:center}.cartao .row{gap:10px}.cartao .grow{flex-direction:column;align-items:flex-start;gap:0}
#ia-uso .stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}#ia-uso .stat{padding:6px 0;background:none;border:0;box-shadow:none}#ia-uso .stat .k{font-size:12px}#ia-uso .stat .v{font-size:18px;margin:2px 0}#ia-uso .stat small{font-size:11px;display:block}
.compose .file-name{font-size:12px;color:var(--accent);margin:0 0 6px 4px}
.compose button.send{border-radius:50%;width:44px;height:44px;justify-content:center;padding:0}
.fichacol{border-left:1px solid var(--line);background:var(--surface);overflow:auto}
.ficha{padding:18px}.ficha .head{display:flex;gap:12px;align-items:center}.ficha .head b{font-size:16px}
.act{font-size:12px;color:var(--muted);border-left:2px solid var(--line);padding:2px 0 2px 10px;margin:6px 0}
.botbox{display:flex;gap:10px;align-items:center;padding:10px 12px;border-radius:10px;background:var(--surface-2)}

/* ---------- funil ---------- */
.boardhead{padding:16px 24px 12px;display:flex;gap:14px;align-items:center;flex-wrap:wrap}
.ptabs{display:flex;gap:6px;overflow-x:auto;padding:0 24px 12px;scrollbar-width:none}
.ptabs a{display:flex;gap:8px;align-items:center;padding:7px 12px;border-radius:10px;border:1px solid var(--line);background:var(--surface);color:var(--muted);font-weight:600;white-space:nowrap;text-decoration:none!important}
.ptabs a.on{color:var(--ink);border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
.seg{display:inline-flex;border:1px solid var(--line);border-radius:10px;overflow:hidden;background:var(--surface);flex-shrink:0}
.seg a{padding:7px 12px;font-weight:600;font-size:13px;color:var(--muted);text-decoration:none!important;white-space:nowrap}
.seg a.on{background:var(--accent-soft);color:var(--ink)}
.kpis{display:flex;gap:18px;flex-wrap:wrap}.kpis div{font-size:12px;color:var(--muted)}.kpis b{display:block;color:var(--ink);font-size:15px}
.board{display:flex;gap:14px;overflow-x:auto;padding:4px 24px 24px;scroll-padding-inline:24px;align-items:flex-start;flex:1;min-height:0;scroll-snap-type:x proximity}
.col{background:var(--surface-2);border:1px solid var(--line);border-radius:var(--radius);min-width:280px;width:280px;display:flex;flex-direction:column;max-height:100%;scroll-snap-align:start}
.col .ch{padding:12px 14px 4px;display:flex;align-items:center;gap:8px;font-weight:700}.col .ch .n{margin-left:auto;color:var(--muted);font-weight:600;font-size:12px;background:var(--surface);border-radius:99px;padding:1px 8px;border:1px solid var(--line)}
.col .sum{padding:0 14px 8px;font-size:12px;color:var(--muted)}.col .dot{width:8px;height:8px;border-radius:50%;background:var(--muted)}.col.ganho .dot{background:var(--ok)}.col.perdido .dot{background:var(--danger)}.col.aberta .dot{background:var(--accent)}
.cards{padding:8px;display:flex;flex-direction:column;gap:8px;min-height:80px;overflow:auto;flex:1;border-radius:0 0 var(--radius) var(--radius)}
.cards.over{background:var(--accent-soft)}
.kcard{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:10px 12px;cursor:grab;color:var(--ink);display:block;text-decoration:none!important;box-shadow:0 1px 2px rgba(0,0,0,.04);transition:box-shadow .15s}
.kcard:hover{box-shadow:var(--shadow)}.kcard.dragging{opacity:.4}
.kcard .l1{display:flex;gap:8px;align-items:center}.kcard .l1 b{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kcard .prev{color:var(--muted);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:4px}
.kcard .l3{display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-top:6px}.kcard .l3 .when{margin-left:auto;font-size:11px;color:var(--muted)}
.kcard select{display:none;margin-top:8px;padding:6px 8px;font-size:12px}

/* ---------- configurações ---------- */
.prow{display:flex;gap:14px;align-items:flex-start}
.stages{display:flex;flex-direction:column;gap:6px;margin-top:12px}
.stage{display:flex;gap:6px;align-items:center;flex-wrap:wrap;background:var(--surface-2);border:1px solid var(--line);border-radius:10px;padding:6px}
.stage input{width:auto;flex:1;min-width:140px;padding:6px 9px}.stage select{width:auto;padding:6px 8px}
.kv{display:grid;grid-template-columns:200px 1fr;gap:8px 16px;align-items:center}.kv>div:nth-child(odd){color:var(--muted);font-size:13px}
.ok-dot,.off-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px}.ok-dot{background:var(--ok)}.off-dot{background:var(--muted)}

/* ---------- editor do bot ---------- */
.botgrid{display:grid;grid-template-columns:1fr 380px;gap:20px;align-items:start}
.opt{display:grid;grid-template-columns:1fr 180px auto;gap:8px;align-items:start;padding:10px;border:1px solid var(--line);border-radius:12px;background:var(--surface-2);margin-top:8px}
.opt textarea{grid-column:1/-1;min-height:44px}
.phone{position:sticky;top:0;border-radius:28px;background:#0b141a;padding:10px;box-shadow:var(--shadow)}
.phone .scr{border-radius:20px;background:#efeae2 url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='40'%3E%3Ccircle cx='2' cy='2' r='1' fill='%23d8d2c8'/%3E%3C/svg%3E");height:560px;display:flex;flex-direction:column;overflow:hidden}
.phone .bar2{background:#075e54;color:#fff;padding:12px 14px;display:flex;gap:10px;align-items:center;font-weight:600}
.phone .chat{flex:1;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:6px;font-size:13px;color:#111}
.phone .b{background:#fff;border-radius:10px;padding:6px 9px;max-width:85%;align-self:flex-start;white-space:pre-wrap;box-shadow:0 1px 1px rgba(0,0,0,.08)}
.phone .b.me{align-self:flex-end;background:#d9fdd3}.phone .btns{display:flex;flex-direction:column;gap:4px;align-self:flex-start;width:85%}
.phone .btns span{background:#fff;color:#027eb5;text-align:center;border-radius:10px;padding:6px;font-weight:600;box-shadow:0 1px 1px rgba(0,0,0,.08)}

/* ---------- login ---------- */
.auth{min-height:100vh;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:20px;background:radial-gradient(1200px 600px at 10% -10%,#6d4cff33,transparent),radial-gradient(900px 500px at 110% 110%,#c04cff26,transparent),var(--bg)}
.auth .card{width:100%;max-width:380px;padding:28px}.auth .brand{color:var(--ink);padding:0 0 18px}.auth button{width:100%;justify-content:center;margin-top:18px;padding:11px}

/* ---------- menu e ficha recolhíveis (computador) ---------- */
.brandrow{display:flex;align-items:center;gap:4px;padding-bottom:12px}.brandrow .brand{flex:1;min-width:0;padding-bottom:6px}
.sidetoggle{background:transparent;color:var(--side-muted);padding:7px;flex:none}.sidetoggle:hover{background:var(--side-hover);color:#fff}
@media (min-width:761px){
  .app{transition:grid-template-columns .18s ease}
  .side-mini .app{grid-template-columns:68px 1fr}
  .side-mini .side{padding:14px 8px;overflow:hidden}
  .side-mini .brandrow{flex-direction:column;gap:8px}.side-mini .brand{padding:6px 0;justify-content:center}
  .side-mini .brand .bt,.side-mini .nav .nm,.side-mini .nav .sec-title,.side-mini .me .who{display:none}
  .side-mini .nav .sec-title+a{margin-top:12px}
  .side-mini .nav a{justify-content:center;padding:10px 0;position:relative}
  .side-mini .nav a .badge{position:absolute;top:2px;right:4px;margin:0;height:16px;min-width:16px;font-size:10px;padding:0 4px}
  .side-mini .me{flex-direction:column;padding:12px 0 0}
}
@media (min-width:1101px){
  .inbox:not(.hasLead){grid-template-columns:340px 1fr}.inbox:not(.hasLead)>.fichacol{display:none}
  .ficha-off .inbox{grid-template-columns:340px 1fr}.ficha-off .inbox>.fichacol{display:none}
  .ficha-off [data-toggle-ficha].sec{background:var(--surface-2)}
}

/* ---------- agente: conhecimento e imagens ---------- */
.saber{margin-top:12px;border-top:1px solid var(--line);padding-top:10px}.saber summary{cursor:pointer;font-weight:600;display:flex;align-items:center;gap:6px}
.saber textarea{margin-top:8px}
.galeria{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;margin-top:10px}
.gimg{display:flex;flex-direction:column;gap:6px;background:var(--surface-2);border-radius:10px;padding:8px}.gimg img{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:6px;display:block}
.gimg input{font-size:12px;padding:6px 8px}
.perigo{margin-top:18px;border-top:1px solid var(--line);padding-top:10px}.perigo summary{cursor:pointer;color:var(--muted);font-size:13px}

/* ---------- celular ---------- */
@media (max-width:1100px){.inbox{grid-template-columns:300px 1fr}.inbox>.fichacol{display:none;position:fixed;inset:0 0 0 auto;width:min(380px,100%);z-index:40;box-shadow:var(--shadow);padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)}.inbox.showficha>.fichacol{display:block}.botgrid{grid-template-columns:1fr}.phone{position:static}}
@media (max-width:760px){
  .app{grid-template-columns:1fr}.side{display:none}
  .content{padding-bottom:calc(var(--tabbar) + env(safe-area-inset-bottom))}
  .top{padding:calc(10px + env(safe-area-inset-top)) 14px 10px;min-height:calc(56px + env(safe-area-inset-top));position:sticky;top:0;z-index:5}.top h1{font-size:17px}
  .page{padding:14px}
  .tabbar{display:flex;position:fixed;left:0;right:0;bottom:0;height:calc(var(--tabbar) + env(safe-area-inset-bottom));padding-bottom:env(safe-area-inset-bottom);background:var(--surface);border-top:1px solid var(--line);z-index:30}
  .tabbar a{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;font-size:11px;font-weight:600;color:var(--muted);position:relative;text-decoration:none!important}
  .tabbar a.on{color:var(--accent)}.tabbar a .badge{position:absolute;top:6px;left:calc(50% + 6px);height:17px;min-width:17px;font-size:10px}
  .inbox{grid-template-columns:1fr}.inbox.hasLead .listcol{display:none}.inbox:not(.hasLead) .chatcol{display:none}
  .inbox.hasLead{position:fixed;inset:0;z-index:20;background:var(--bg);padding-top:env(safe-area-inset-top)}body:has(.inbox.hasLead) .tabbar{display:none}.inbox.hasLead .compose{padding-bottom:calc(10px + env(safe-area-inset-bottom))}.top.hide-m{display:none}
  .chathead .back{display:inline-flex}.msgs{padding:12px}
  .boardhead{padding:12px 14px 8px}.ptabs{padding:0 14px 10px}.board{padding:4px 14px 14px;scroll-padding-inline:14px;scroll-snap-type:x mandatory}.boardhead>.grow{flex:1 1 calc(100% - 70px);min-width:0}.boardhead{align-items:flex-start}.boardhead .kpis{display:grid;grid-template-columns:repeat(2,minmax(0,max-content));gap:8px 22px}.boardhead .kpis div{white-space:nowrap}.boardhead .search{flex:1;width:auto!important}.col{min-width:84vw;width:84vw}
  .kcard select{display:block}.kv{grid-template-columns:1fr}.opt{grid-template-columns:1fr}
}
@media (min-width:761px){.chathead .back{display:none}}
@media (prefers-color-scheme:dark){.notaform textarea,.msg.nota textarea{background:#2a2410;color:#f3e6b3;border-color:#5c4c1c}.notaform textarea::placeholder{color:#a8975c}.msg.nota{background:#2b2511;color:#f3e6b3;border-color:#5c4c1c}.msg.nota .meta{color:#bba868}}
`+ (condominio ? condoCss() : '');

/** Modo condomínio: cores da marca Max (verde e laranja), quadro de chamados, tabelas e barra inferior rolável. */
function condoCss() {
  return String.raw`
:root{--accent:#1d7a3e;--accent-2:#2a9a52;--accent-soft:#e3f2e8;--bubble-out:#dff3e5;
  --side:#0f4526;--side-ink:#d7eadd;--side-muted:#8fb79c;--side-hover:#155a33;--side-active:#1b6a3d;--brand-2:#ef5a24}
@media (prefers-color-scheme:dark){:root{--accent:#3bb36a;--accent-2:#52c47e;--accent-ink:#06210f;--accent-soft:#16301f;--bubble-out:#1d3b28;
  --side:#0a2616;--side-hover:#113520;--side-active:#17442a}}
.brand .mark{background:linear-gradient(135deg,var(--accent),var(--brand-2,#ef5a24))}
.cham{display:grid;grid-template-columns:repeat(4,minmax(220px,1fr));gap:12px;overflow-x:auto;padding-bottom:6px}
.cham .ccol{background:var(--surface-2);border:1px solid var(--line);border-radius:var(--radius);padding:10px;min-height:120px}
.cham .ccol h3{margin:2px 0 10px;display:flex;justify-content:space-between}
.cham .cc{display:block;background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:10px;margin-bottom:8px;color:var(--ink);text-decoration:none!important}
.cham .cc.alta{border-left:4px solid var(--danger)}.urg{color:var(--danger)}
.cdet{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:14px;align-items:start}@media (max-width:860px){.cdet{grid-template-columns:1fr}}
.fotos{display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:8px;margin-bottom:6px}.fotos img,.fotos video{width:100%;aspect-ratio:1;object-fit:cover;border-radius:10px;display:block;background:#0001}
.tl{list-style:none;margin:0;padding:0}.tl li{padding:8px 0 8px 14px;border-left:2px solid var(--line);margin-left:4px;position:relative}.tl li::before{content:'';position:absolute;left:-6px;top:13px;width:10px;height:10px;border-radius:50%;background:var(--accent)}
.chip.st-aberto{background:#fff1e8;color:#b8410f;border-color:#f6c9ad}.chip.st-andamento{background:var(--accent-soft);color:var(--accent);border-color:transparent}.chip.st-concluido{background:var(--accent);color:#fff;border-color:transparent}
table.tab{width:100%;border-collapse:collapse}table.tab th,table.tab td{text-align:left;padding:9px 8px;border-bottom:1px solid var(--line)}table.tab th{font-size:12px;color:var(--muted);font-weight:600}
.contatos{border:1px solid var(--line);border-radius:12px;margin-top:12px;overflow:hidden}.contato+.contato{border-top:1px solid var(--line)}
.contato summary{display:flex;align-items:center;gap:10px;padding:12px;min-height:56px;cursor:pointer;list-style:none}.contato summary::-webkit-details-marker{display:none}
.contato summary small{display:block;line-height:1.35;margin-top:2px}.contato summary .chip{flex:none}.contato summary svg{flex:none;width:16px;height:16px;color:var(--muted);transition:transform .15s}.contato[open] summary svg{transform:rotate(180deg)}
.contato[open]{background:var(--surface-2)}.contato .campos{display:grid;grid-template-columns:1fr 1fr;gap:4px 12px;padding:0 12px 14px}.contato .marca{grid-column:1/-1}
.marca{display:flex;gap:10px;align-items:flex-start;color:var(--ink);cursor:pointer;margin:10px 0 0}.marca input{flex:none;width:20px;height:20px;margin:0;accent-color:var(--accent)}.marca small{display:block;font-weight:400;margin-top:2px}
.ajuda>textarea{margin-top:6px}.so-m,.tabbar .mais{display:none}.cab{align-items:flex-end;flex-wrap:wrap;gap:10px}
.marca.destaque{background:var(--accent-soft);border-radius:12px;padding:12px}.ajuda{margin-top:12px}.ajuda summary{cursor:pointer;font-size:13px;font-weight:600;color:var(--accent);padding:6px 0}.ajuda p{margin:6px 0}
@media (max-width:760px){.tabbar a,.tabbar .mais{flex:1 1 0;min-width:0}.tabbar [data-unread]{display:contents}
  .tabbar .mais{display:block}.mais>summary{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;font-size:11px;font-weight:600;color:var(--muted);cursor:pointer;list-style:none}.mais>summary::-webkit-details-marker{display:none}.mais>summary.on,.mais[open]>summary{color:var(--accent)}
  .mais[open]>summary::before{content:'';position:fixed;inset:0 0 calc(var(--tabbar) + env(safe-area-inset-bottom));background:#0006}
  .mais .folha{position:fixed;left:0;right:0;bottom:calc(var(--tabbar) + env(safe-area-inset-bottom));background:var(--surface);border-radius:18px 18px 0 0;border-bottom:1px solid var(--line);padding:10px}
  .tabbar .folha a{flex-direction:row;justify-content:flex-start;gap:14px;padding:14px 12px;font-size:15px;color:var(--ink);border-radius:12px}.tabbar .folha a.on{color:var(--accent);background:var(--accent-soft)}.mais svg{width:20px;height:20px}
  h1.dup{display:none}.cab>.grow{flex:1 1 100%}.cab>.btn{width:100%;justify-content:center;padding:11px}
  .stats:not(#ia-uso .stats){grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.stats:not(#ia-uso .stats) .stat{padding:11px 14px;display:flex;align-items:center;justify-content:space-between;gap:8px}.stats:not(#ia-uso .stats) .stat .v{font-size:20px;margin:0}
  .filters .pills{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;margin:0 -12px;padding:0 12px}.pills::-webkit-scrollbar{display:none}.pills a{flex:none;padding:7px 12px}
  .cham{grid-template-columns:1fr;overflow:visible}.cham .ccol{min-height:0}.cham .ccol.vazia{padding:10px;opacity:.7}.cham .vazia h3{margin:0}.cham .vazia>small{display:none}
  .aptos th:nth-child(n+5),.aptos td:nth-child(n+5){display:none}.so-m{display:block;white-space:nowrap}.aptos td:nth-child(3){width:50%}.kv>*{min-width:0}.cdet .kv{grid-template-columns:104px 1fr;gap:10px 12px;align-items:start}
  .compose textarea::placeholder{white-space:nowrap}
  .contato .campos{grid-template-columns:1fr}.aghead{align-items:flex-start}.aghead>span{margin-top:9px}.aghead>button{width:100%;justify-content:center}}
`;
}

export const JS = String.raw`
(function(){
const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];
// confirmação em botões perigosos
document.addEventListener('click',e=>{const b=e.target.closest('[data-confirm]');if(b&&!confirm(b.dataset.confirm))e.preventDefault();});
document.addEventListener('submit',e=>{const f=e.target.closest('form[data-wait]');if(!f||e.defaultPrevented)return;const b=$('button',f);if(b){b.disabled=true;b.textContent=f.dataset.wait;}});
// flash some sozinho
setTimeout(()=>$$('.flash.ok').forEach(f=>f.remove()),5000);
// ficha (gaveta no celular/tablet)
$$('select[data-nav]').forEach(s=>s.addEventListener('change',()=>{location.href=s.value;}));
const lembrar=(k,v)=>{try{localStorage.setItem(k,v)}catch(e){}};
$$('[data-toggle-ficha]').forEach(b=>b.addEventListener('click',()=>{
  if(matchMedia('(min-width:1101px)').matches){const off=document.documentElement.classList.toggle('ficha-off');lembrar('crm.ficha',off?'off':'on');}
  else $('.inbox').classList.toggle('showficha');
}));
$$('[data-toggle-side]').forEach(b=>b.addEventListener('click',()=>{const mini=document.documentElement.classList.toggle('side-mini');lembrar('crm.side',mini?'mini':'full');}));

// ---- conversas: atualização automática
const msgs=$('#msgs'),lista=$('#lista');
const atBottom=()=>!msgs||msgs.scrollHeight-msgs.scrollTop-msgs.clientHeight<80;
if(msgs)msgs.scrollTop=msgs.scrollHeight;
async function atualizar(){
    if(document.hidden||!(lista||msgs))return;
    try{
      const r=await fetch('/painel/conversas/atualizar'+location.search,{headers:{accept:'application/json'}});
      if(r.status===401){location.reload();return;}
      if(!r.ok)return;const d=await r.json();
      if(lista&&lista.dataset.h!==d.listaHash){lista.innerHTML=d.lista;lista.dataset.h=d.listaHash;}
      if(msgs&&d.msgs!=null&&msgs.dataset.h!==d.msgsHash&&!$('form',msgs)&&!$('.msg.pending',msgs)){const b=atBottom();msgs.innerHTML=d.msgs;msgs.dataset.h=d.msgsHash;if(b)msgs.scrollTop=msgs.scrollHeight;}
      if(msgs){let dg=$('.msg.typing',msgs);if(d.digitando&&!dg){const b=atBottom();dg=document.createElement('div');dg.className='msg automacao typing';dg.innerHTML='<span></span><span></span><span></span><div class="meta"></div>';dg.lastChild.textContent='✨ '+d.digitando+' digitando…';msgs.appendChild(dg);if(b)msgs.scrollTop=msgs.scrollHeight;}else if(!d.digitando&&dg)dg.remove();}
      const t=$('.tabbar [data-unread]');if(t)t.innerHTML=d.naoLidas?'<span class="badge">'+d.naoLidas+'</span>':'';
    }catch(e){}
}
if(lista||msgs)setInterval(atualizar,2500);
const ta=$('#envio textarea');
if(ta){
  const fit=()=>{ta.style.height='auto';ta.style.height=Math.min(ta.scrollHeight,180)+'px';};
  ta.addEventListener('input',fit);
  ta.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&matchMedia('(min-width:761px)').matches){e.preventDefault();if(ta.value.trim()||$('#envio input[type=file]').files.length)ta.form.requestSubmit();}});
  const f=$('#envio input[type=file]'),fn=$('#envio-arquivo');
  if(f)f.addEventListener('change',()=>{fn.textContent=f.files.length?'📎 '+f.files[0].name:'';});
}
// envio sem recarregar a página: a bolha aparece na hora e o envio segue em segundo plano
const escH=s=>s.replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const hora=()=>new Date().toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'});
const enviarAsync=(form,cls)=>form&&form.addEventListener('submit',async e=>{
  if(!window.fetch||!msgs)return;e.preventDefault();
  const t=$('textarea',form),fi=$('input[type=file]',form),txt=t.value.trim(),arq=fi&&fi.files[0];
  if(!txt&&!arq)return;
  const fd=new FormData(form);
  const vazio=$('.empty',msgs);if(vazio)vazio.remove();
  const b=document.createElement('div');b.className='msg pending '+cls;
  b.innerHTML=(arq?'<div class="muted">📎 '+escH(arq.name)+'</div>':'')+escH(txt)+'<div class="meta">'+hora()+'</div>';
  msgs.appendChild(b);msgs.scrollTop=msgs.scrollHeight;
  t.value='';t.style.height='auto';if(fi){fi.value='';const fn=$('#envio-arquivo');if(fn)fn.textContent='';}t.dispatchEvent(new Event('input'));t.focus();
  try{
    const r=await fetch(form.action,{method:'POST',body:arq?fd:new URLSearchParams(fd),headers:{accept:'application/json'}});
    if(r.status===401){location.reload();return;}
    const d=await r.json().catch(()=>({ok:false,erro:'Erro '+r.status}));
    if(!d.ok)throw new Error(d.erro||'Não foi enviado.');
    b.classList.remove('pending');msgs.dataset.h='';atualizar();
  }catch(err){b.classList.remove('pending');b.classList.add('failed');b.insertAdjacentHTML('beforeend','<div class="err">'+escH(err.message)+'</div>');if(!t.value)t.value=txt;}
});
enviarAsync($('#envio'),'saida');enviarAsync($('.notaform'),'nota');
// ---- áudio: toque grava sem segurar (envia no botão); segurar e soltar envia; arrastar para o lado cancela
const mic=$('#mic');
if(mic&&ta&&msgs){
  const form=ta.form,btn=$('#envio-btn'),fi=$('input[type=file]',form),aviso=$('#envio-arquivo'),tEl=$('#rec-t'),dica=$('#rec-dica');
  const pode=!!(navigator.mediaDevices&&navigator.mediaDevices.getUserMedia&&window.MediaRecorder);
  const trocar=()=>{const vazio=!ta.value.trim()&&!(fi&&fi.files.length);mic.hidden=!pode||!vazio;btn.hidden=pode&&vazio;};
  ta.addEventListener('input',trocar);if(fi)fi.addEventListener('change',trocar);trocar();
  const tipos=['audio/ogg;codecs=opus','audio/mp4','audio/webm;codecs=opus','audio/webm'];
  let st='parado',seg=false,t0=0,x0=0,rec=null,stream=null,partes=[],relogio=null,inicio=0;
  const mmss=s=>Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0');
  const limpar=()=>{clearInterval(relogio);form.classList.remove('gravando','travado');if(stream)stream.getTracks().forEach(t=>t.stop());stream=null;rec=null;st='parado';trocar();};
  const travar=()=>{if(st!=='gravando')return;form.classList.add('travado');dica.textContent='Gravando…';};
  const parar=enviar=>{if(!rec||st!=='gravando')return;const dur=(Date.now()-inicio)/1000,r=rec,tipo=r.mimeType||'audio/webm';
    st='parando';r.onstop=()=>{const blob=new Blob(partes,{type:tipo});limpar();if(enviar&&dur>=0.7)mandar(blob,tipo,dur);else if(enviar)aviso.textContent='Áudio muito curto: segure para gravar ou toque para gravar sem segurar.';};r.stop();};
  const comecar=async()=>{
    st='abrindo';aviso.textContent='';
    try{stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}});}
    catch(e){st='parado';aviso.textContent='Não deu para usar o microfone. Libere o acesso ao microfone para este site e tente de novo.';return;}
    const mt=tipos.find(t=>MediaRecorder.isTypeSupported&&MediaRecorder.isTypeSupported(t));
    try{rec=new MediaRecorder(stream,mt?{mimeType:mt}:undefined);}catch(e){limpar();aviso.textContent='Este navegador não grava áudio.';return;}
    partes=[];rec.ondataavailable=e=>{if(e.data&&e.data.size)partes.push(e.data);};rec.start(250);
    st='gravando';inicio=Date.now();form.classList.add('gravando');tEl.textContent='0:00';dica.textContent='Solte para enviar · deslize para cancelar';
    relogio=setInterval(()=>{const s=(Date.now()-inicio)/1000;tEl.textContent=mmss(s);if(s>=600)parar(true);},250);
    if(!seg)travar();
  };
  mic.addEventListener('contextmenu',e=>e.preventDefault());
  mic.addEventListener('pointerdown',e=>{if(st!=='parado')return;e.preventDefault();seg=true;t0=Date.now();x0=e.clientX;try{mic.setPointerCapture(e.pointerId);}catch(_){}comecar();});
  mic.addEventListener('pointermove',e=>{if(seg&&st==='gravando'&&!form.classList.contains('travado')&&Math.abs(e.clientX-x0)>90){seg=false;parar(false);aviso.textContent='Áudio descartado.';}});
  mic.addEventListener('pointerup',()=>{if(!seg)return;seg=false;if(st!=='gravando')return;if(Date.now()-t0<400)travar();else parar(true);});
  mic.addEventListener('pointercancel',()=>{if(seg){seg=false;travar();}});
  $('#rec-send').addEventListener('click',()=>parar(true));
  $('#rec-cancel').addEventListener('click',()=>{seg=false;parar(false);});
  const mandar=async(blob,tipo,dur)=>{
    const ext=tipo.includes('ogg')?'ogg':tipo.includes('mp4')?'m4a':'webm';
    const fd=new FormData();fd.append('voz','1');fd.append('arquivo',blob,'audio.'+ext);
    const vazio=$('.empty',msgs);if(vazio)vazio.remove();
    const b=document.createElement('div');b.className='msg pending saida';
    b.innerHTML='<div>🎤 Áudio '+mmss(dur)+'</div><div class="meta">'+hora()+'</div>';msgs.appendChild(b);msgs.scrollTop=msgs.scrollHeight;
    try{
      const r=await fetch(form.action,{method:'POST',body:fd,headers:{accept:'application/json'}});
      if(r.status===401){location.reload();return;}
      const d=await r.json().catch(()=>({ok:false,erro:'Erro '+r.status}));
      if(!d.ok)throw new Error(d.erro||'Não foi enviado.');
      b.classList.remove('pending');msgs.dataset.h='';atualizar();
    }catch(err){b.classList.remove('pending');b.classList.add('failed');b.insertAdjacentHTML('beforeend','<div class="err">'+escH(err.message)+'</div>');}
  };
}
// editar nota interna
if(msgs)msgs.addEventListener('click',async e=>{
  const ed=e.target.closest('[data-edit-nota]');
  if(ed){const n=ed.closest('.msg.nota'),nt=$('.nt',n);if($('form',n))return;
    const f=document.createElement('form');f.innerHTML='<textarea required></textarea><div class="acts"><button type="button" class="ghost sm" data-cancel>Cancelar</button><button class="sm">Salvar</button></div>';
    $('textarea',f).value=nt.textContent;nt.hidden=true;n.insertBefore(f,nt.nextSibling);$('textarea',f).focus();
    f.addEventListener('submit',async ev=>{ev.preventDefault();const v=$('textarea',f).value.trim();if(!v)return;
      const r=await fetch('/painel/mensagens/'+ed.dataset.editNota+'/nota',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',accept:'application/json'},body:new URLSearchParams({texto:v})});
      const d=await r.json().catch(()=>({ok:false}));if(!d.ok){alert(d.erro||'Não foi possível salvar.');return;}
      f.remove();msgs.dataset.h='';atualizar();});
    return;}
  const c=e.target.closest('[data-cancel]');if(c){const n=c.closest('.msg.nota');$('form',n).remove();$('.nt',n).hidden=false;}
});

// abas do campo de envio (mensagem x nota interna)
$$('[data-ctab]').forEach(b=>b.addEventListener('click',()=>{$$('[data-ctab]').forEach(x=>x.classList.toggle('on',x===b));$$('[data-cpane]').forEach(p=>p.hidden=p.dataset.cpane!==b.dataset.ctab);const t=$('[data-cpane="'+b.dataset.ctab+'"] textarea');if(t)t.focus();}));
const tn=$('.notaform textarea');if(tn)tn.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&matchMedia('(min-width:761px)').matches){e.preventDefault();if(tn.value.trim())tn.form.requestSubmit();}});

// ---- funil: arrastar e soltar (e seletor no celular)
const board=$('.board[data-projeto]');
if(board){
  const pid=Number(board.dataset.projeto);let drag=null;
  const mover=async(id,etapa,pos)=>{
    const r=await fetch('/painel/leads/'+id+'/mover',{method:'POST',headers:{'content-type':'application/json',accept:'application/json'},body:JSON.stringify({projeto_id:pid,etapa_id:etapa,posicao:pos})});
    if(!r.ok)alert('Não foi possível mover o card.');location.reload();
  };
  const transferir=async(id,para)=>{
    const r=await fetch('/painel/leads/'+id+'/transferir',{method:'POST',headers:{'content-type':'application/json',accept:'application/json'},body:JSON.stringify({para:para||''})});
    if(!r.ok)alert('Não foi possível transferir a conversa.');location.reload();
  };
  $$('.kcard',board).forEach(c=>{
    c.addEventListener('dragstart',e=>{drag=c;c.classList.add('dragging');e.dataTransfer.effectAllowed='move';});
    c.addEventListener('dragend',()=>{c.classList.remove('dragging');drag=null;$$('.cards.over').forEach(x=>x.classList.remove('over'));});
    const s=$('select',c);if(s){s.addEventListener('click',e=>e.preventDefault());s.addEventListener('change',()=>mover(c.dataset.id,Number(s.value)));}
  });
  const after=(col,y)=>$$('.kcard:not(.dragging)',col).find(el=>{const r=el.getBoundingClientRect();return y<r.top+r.height/2;});
  $$('.cards',board).forEach(col=>{
    col.addEventListener('dragover',e=>{if(!drag)return;e.preventDefault();col.classList.add('over');const a=after(col,e.clientY);a?col.insertBefore(drag,a):col.appendChild(drag);});
    col.addEventListener('dragleave',e=>{if(!col.contains(e.relatedTarget))col.classList.remove('over');});
    col.addEventListener('drop',e=>{e.preventDefault();col.classList.remove('over');if(!drag)return;if(board.dataset.ver==='atendentes')return transferir(drag.dataset.id,col.dataset.resp);mover(drag.dataset.id,Number(col.dataset.etapa),$$('.kcard',col).indexOf(drag));});
  });
}

// ---- editor do bot: opções dinâmicas e prévia
const ed=$('#bot-editor');
if(ed){
  const tpl=$('#opt-tpl'),box=$('#opts');
  const reindex=()=>{$$('.opt',box).forEach((o,i)=>$$('[data-n]',o).forEach(el=>el.name=el.dataset.n+'_'+i));$('#n-opts').value=$$('.opt',box).length;$('#add-opt').disabled=$$('.opt',box).length>=10;};
  $('#add-opt').addEventListener('click',()=>{box.appendChild(tpl.content.cloneNode(true));reindex();preview();});
  box.addEventListener('click',e=>{const b=e.target.closest('[data-rm]');if(b&&$$('.opt',box).length>1){b.closest('.opt').remove();reindex();preview();}});
  const fmt=s=>s.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c])).replace(/\*([^*\n]+)\*/g,'<b>$1</b>').replace(/_([^_\n]+)_/g,'<i>$1</i>');
  const preview=()=>{
    const v=n=>(ed.elements[n]||{}).value||'';const nome=v('perguntaNome')?'Maria':'Maria (WhatsApp)';
    const sub=s=>s.replace(/\{\{\s*nome\s*\}\}/g,nome);
    const ops=$$('.opt',box).map(o=>({t:$('[data-n=titulo]',o).value,r:$('[data-n=resposta]',o).value})).filter(o=>o.t);
    const esc=s=>fmt(sub(s));let h='<div class="b me">oi</div>';
    if(v('boasVindas'))h+='<div class="b">'+esc(v('boasVindas'))+'</div>';
    if(v('perguntaNome'))h+='<div class="b">'+esc(v('perguntaNome'))+'</div><div class="b me">Maria</div>';
    h+='<div class="b">'+esc(v('textoMenu'))+'</div>';
    h+=ops.length<=3?'<div class="btns">'+ops.map(o=>'<span>'+fmt(o.t)+'</span>').join('')+'</div>':'<div class="btns"><span>☰ Ver opções</span></div>';
    if(ops[0]){h+='<div class="b me">'+fmt(ops[0].t)+'</div>';if(ops[0].r)h+='<div class="b">'+esc(ops[0].r)+'</div>';}
    h+='<div class="b">'+esc(v('mensagemFinal').replace(/\{\{\s*assunto\s*\}\}/g,ops[0]?ops[0].t:''))+'</div>';
    $('#preview').innerHTML=h;
  };
  ed.addEventListener('input',preview);reindex();preview();
}

// ---- logo: mostra a imagem escolhida antes de salvar
$$('input[type=file][data-preview]').forEach(i=>i.addEventListener('change',()=>{const img=document.getElementById(i.dataset.preview);if(img&&i.files[0]){img.src=URL.createObjectURL(i.files[0]);img.hidden=false;}}));

// ---- template: variáveis e prévia
$$('.tplform').forEach(f=>{
  const sel=$('select',f),box=$('.tplvars',f),prev=$('.tplprev',f);
  const esc2=s=>s.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
  const render=()=>{const o=sel.selectedOptions[0];if(!o||!o.value){prev.hidden=true;return;}
    const vals=$$('input',box).map(i=>i.value);let t=esc2(o.dataset.body||'');
    t=t.replace(/\{\{\s*(\d+)\s*\}\}/g,(m,n)=>vals[n-1]?'<b>'+esc2(vals[n-1])+'</b>':m);prev.innerHTML=t;prev.hidden=!t;};
  sel.addEventListener('change',()=>{const o=sel.selectedOptions[0];const n=Number(o&&o.dataset.vars||0);box.innerHTML='';
    for(let i=1;i<=n;i++){const l=document.createElement('label');l.innerHTML='{{'+i+'}}'+(i===1?' (nome)':'')+'<input name="p'+i+'" required maxlength="500">';box.appendChild(l);if(i===1)$('input',l).value=f.dataset.nome||'';}
    render();});
  box.addEventListener('input',render);
});

// ---- copiar para a área de transferência
document.addEventListener('click',async e=>{const b=e.target.closest('[data-copy]');if(!b)return;const i=$(b.dataset.copy);if(!i)return;
  try{await navigator.clipboard.writeText(i.value);}catch(_){i.select();document.execCommand('copy');}
  const t=b.innerHTML;b.textContent='Copiado!';setTimeout(()=>b.innerHTML=t,1500);});

// ---- app instalável
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
// ---- notificações push (Ajustes › App)
const pc=$('#push-card');
if(pc){
  const st=$('#push-st'),on=$('#push-on'),off=$('#push-off'),tst=$('#push-teste'),prefs=$('#push-prefs');
  const post=(u,b)=>fetch(u,{method:'POST',headers:{'content-type':'application/json',accept:'application/json'},body:JSON.stringify(b||{})}).then(r=>r.json());
  const b64=s=>{const p='='.repeat((4-s.length%4)%4);const raw=atob((s+p).replace(/-/g,'+').replace(/_/g,'/'));return Uint8Array.from(raw,c=>c.charCodeAt(0));};
  const lerPrefs=()=>Object.fromEntries($$('[data-pref]',prefs).map(i=>[i.dataset.pref,i.checked]));
  const mostrar=(ativo,p)=>{on.hidden=ativo;off.hidden=!ativo;tst.hidden=!ativo;prefs.hidden=!ativo;if(p)$$('[data-pref]',prefs).forEach(i=>i.checked=p[i.dataset.pref]!==false);st.textContent=ativo?'Ativas neste aparelho.':'';};
  const ios=/iphone|ipad/i.test(navigator.userAgent),standalone=matchMedia('(display-mode: standalone)').matches||navigator.standalone;
  const sup='serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window;
  if(!sup){on.disabled=true;if(ios&&!standalone)$('#push-ios').hidden=false;else st.textContent='Este navegador não aceita notificações push.';}
  else{
    if(Notification.permission==='denied')$('#push-bloq').hidden=false;
    navigator.serviceWorker.ready.then(r=>r.pushManager.getSubscription()).then(async s=>{if(!s)return mostrar(false);const e=await post('/painel/push/estado',{endpoint:s.endpoint});if(e.inscrito)mostrar(true,e.prefs);else{await post('/painel/push/inscrever',{subscription:s.toJSON(),prefs:lerPrefs()});mostrar(true);}}).catch(()=>{});
    on.addEventListener('click',async()=>{
      on.disabled=true;st.textContent='Ativando…';
      try{
        const perm=await Notification.requestPermission();
        if(perm!=='granted'){$('#push-bloq').hidden=false;st.textContent='';return;}
        const reg=await navigator.serviceWorker.ready;
        const s=await reg.pushManager.getSubscription()||await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:b64(pc.dataset.chave)});
        const r=await post('/painel/push/inscrever',{subscription:s.toJSON(),prefs:lerPrefs()});
        mostrar(true,r.prefs);await post('/painel/push/teste');
      }catch(e){st.textContent='Não deu para ativar: '+e.message;}finally{on.disabled=false;}
    });
    off.addEventListener('click',async()=>{const reg=await navigator.serviceWorker.ready;const s=await reg.pushManager.getSubscription();if(s){await post('/painel/push/cancelar',{endpoint:s.endpoint});await s.unsubscribe().catch(()=>{});}mostrar(false);});
    tst.addEventListener('click',async()=>{await post('/painel/push/teste');st.textContent='Teste enviado.';});
    $$('[data-pref]',prefs).forEach(i=>i.addEventListener('change',async()=>{const reg=await navigator.serviceWorker.ready;const s=await reg.pushManager.getSubscription();if(s)await post('/painel/push/inscrever',{subscription:s.toJSON(),prefs:lerPrefs()});}));
  }
}
let deferred=null;const inst=$('#instalar');
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();deferred=e;if(inst)inst.hidden=false;});
if(inst)inst.addEventListener('click',async()=>{if(!deferred)return;deferred.prompt();await deferred.userChoice;deferred=null;inst.hidden=true;});
if(matchMedia('(display-mode: standalone)').matches)$$('[data-hide-standalone]').forEach(x=>x.hidden=true);
})();
`;

const h = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 10);
export const CSS_HASH = h(CSS);
export const JS_HASH = h(JS);
