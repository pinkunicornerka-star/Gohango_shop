/* GOHANGO app (shop + back office). Data goes through js/supabase-adapter.js,
   business rules live in js/rules.js. */
{
const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const TAB=Math.random().toString(36).slice(2);
const r2=n=>Math.round((+n||0)*10000)/10000;
const fmt=(n,d=2)=>(+n||0).toLocaleString('th-TH',{maximumFractionDigits:d});
const baht=n=>'฿'+(+n||0).toLocaleString('th-TH',{minimumFractionDigits:0,maximumFractionDigits:2});
const yes=v=>v===true||v==='Y'||v==='yes';
const pad=n=>String(n).padStart(2,'0');
const dstr=t=>{const d=new Date(t);return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())};
const tstr=t=>new Date(t).toLocaleTimeString('th-TH',{hour:'2-digit',minute:'2-digit'});
const ST_TH={awaiting_payment:'รอชำระเงิน',pending:'รอคิว',cooking:'กำลังทำ',ready:'พร้อมส่ง',completed:'จัดส่งแล้ว',cancelled:'ยกเลิก'};
const PAY_TH={unpaid:'รอสแกนจ่าย',claimed:'ส่งสลิปแล้ว รอตรวจ',paid:'ตรวจยอดแล้ว'};
const PAY_CL={unpaid:'p-warn',claimed:'p-warn',paid:'p-ok'};
const MV_TH={IN:'ซื้อ/รับเข้า',SALE:'ตัดจากการขาย',WASTE:'ของเสีย/ทิ้ง',ADJUST:'ปรับยอดหลังนับ',RETURN:'คืนสต๊อก'};
const R=window.GH_RULES;const DEF=R.DEFAULTS;
const S={stockcp:null,settings:null,ingredients:{},menus:{},fillings:{},sizes:{},spices:{},orders:{},movements:{},expenses:{},mine:{}};
let db=null,user=null,uid=null,canEdit=false,ready=false;
const set=()=>({...DEF,...(S.settings||{})});
const list=col=>Object.entries(S[col]).map(([id,v])=>({id,...v})).sort((a,b)=>(+a.sort_order||0)-(+b.sort_order||0)||a.id.localeCompare(b.id,'en',{numeric:true}));
const act=col=>list(col).filter(x=>yes(x.active));
let toastT;const toast=m=>{const t=$('#toast');t.textContent=m;t.hidden=false;clearTimeout(toastT);toastT=setTimeout(()=>t.hidden=true,3500)};

/* ---------- PromptPay QR (EMVCo) ---------- */
function crc16(s){let c=0xFFFF;for(let i=0;i<s.length;i++){c^=s.charCodeAt(i)<<8;for(let j=0;j<8;j++)c=(c&0x8000)?((c<<1)^0x1021)&0xFFFF:(c<<1)&0xFFFF}return c.toString(16).toUpperCase().padStart(4,'0')}
const tlv=(id,v)=>id+String(v.length).padStart(2,'0')+v;
function ppPayload(target,amt){const t=String(target||'').replace(/\D/g,'');if(t.length<10)return null;let acc;
  if(t.length>=15)acc=tlv('03',t);else if(t.length>=13)acc=tlv('02',t);else acc=tlv('01',('0000000000000'+t.replace(/^0/,'66')).slice(-13));
  const p=tlv('00','01')+tlv('01',amt?'12':'11')+tlv('29',tlv('00','A000000677010111')+acc)+tlv('53','764')+(amt?tlv('54',(+amt).toFixed(2)):'')+tlv('58','TH')+'6304';return p+crc16(p)}
function qrSvg(text){try{if(typeof qrcode!=='function')return '';const q=qrcode(0,'M');q.addData(text);q.make();return q.createSvgTag({cellSize:5,margin:2,scalable:true})}catch(e){return ''}}

/* ---------- calculations (Business_Rules) ---------- */
const cpu=R.costPerUnit;
const stockFrom=R.stockFrom,stockFromCp=R.stockFromCheckpoint;
const stockMap=()=>canEdit?stockFrom(S.ingredients,Object.values(S.movements)):stockFromCp(S.ingredients,Object.values(S.movements),S.stockcp);
/* catalog context for the shared rules in js/rules.js */
const ctx=()=>({settings:set(),menus:S.menus,fillings:S.fillings,sizes:S.sizes,spices:S.spices,ingredients:S.ingredients});
const usage=it=>R.usage(ctx(),it);
const addU=R.addUsage;
const price=it=>R.price(ctx(),it);
const cost=(it,ing=S.ingredients)=>R.cost({...ctx(),ingredients:ing},it);
const label=it=>R.label(ctx(),it);
const waitRange=q=>R.waitRange(set(),q);
const qStatuses=()=>R.queueStatuses(set());
const queueNow=()=>Object.values(S.orders).filter(o=>qStatuses().includes(o.status)).length;
function stockState(i,cur){if(cur<=0)return['หมด','p-bad'];if(cur<=(+i.min_stock||0))return['ใกล้หมด','p-warn'];return['ปกติ','p-ok']}
const hm=R.hm;
const DAY_TH=['อาทิตย์','จันทร์','อังคาร','พุธ','พฤหัสบดี','ศุกร์','เสาร์'];
const specials=()=>{const a=set().special_days;return Array.isArray(a)?a.filter(x=>x&&/^\d{4}-\d{2}-\d{2}$/.test(x.date)):[]};
const hoursFor=d=>R.hoursForDay(set(),dstr(d),d.getDay());
const isOpen=()=>R.isOpen(set(),new Date());
function nextOpen(){const now=new Date(),n=now.getHours()*60+now.getMinutes();for(let i=0;i<15;i++){const d=new Date(now.getFullYear(),now.getMonth(),now.getDate()+i),h=hoursFor(d);if(h.closed)continue;if(i===0&&n>=hm(h.close))continue;return{d,h,i}}return null}
function openLineHtml(){const s=set(),now=new Date(),th=hoursFor(now);
  if(isOpen())return `<span class="pill p-ok">เปิดรับออเดอร์</span> วันนี้ ${esc(th.open)}–${esc(th.close)} น.${th.note?' · '+esc(th.note):''}`;
  let why=yes(s.pause_orders)?`<span class="pill p-bad">ปิดรับออเดอร์ชั่วคราว</span>${s.pause_note?' '+esc(s.pause_note):''}`:`<span class="pill p-bad">ปิดรับออเดอร์</span>${th.closed&&th.note?' '+esc(th.note):''}`;
  if(yes(s.pause_orders))return why;const nx=nextOpen();if(!nx)return why;
  const when=nx.i===0?'วันนี้':nx.i===1?'พรุ่งนี้':'วัน'+DAY_TH[nx.d.getDay()]+' '+nx.d.getDate()+'/'+(nx.d.getMonth()+1);
  return why+` · เปิดอีกครั้ง${when} ${esc(nx.h.open)} น.`}
const moveLines=R.moveLines;
const itemsUsage=items=>R.itemsUsage(ctx(),items);

/* ---------- private customer details (back office only) ---------- */
const priv={},privPending=new Set();
function needPriv(o){if(!db||!o.uid||o.id in priv||privPending.has(o.id))return;privPending.add(o.id);
  db.doc('customers/'+o.uid+'/orders/'+o.id).get().then(s=>{priv[o.id]=s.exists?s.data():{};privPending.delete(o.id);rerender()}).catch(()=>{priv[o.id]={};privPending.delete(o.id)})}
const pv=o=>priv[o.id]||{};
const slips={},slipPending=new Set();
function needSlip(o){if(!db||!o.uid||!o.has_slip||o.id in slips||slipPending.has(o.id))return;slipPending.add(o.id);
  db.doc('customers/'+o.uid+'/slips/'+o.id).get().then(s=>{const d=s.exists?s.data().data:null;slips[o.id]=slipOK(d)?d:null;slipPending.delete(o.id);rerender()}).catch(()=>{slips[o.id]=null;slipPending.delete(o.id)})}
function slipHtml(o,small){if(!o.has_slip)return '';needSlip(o);if(!(o.id in slips))return '<div class="small muted">กำลังโหลดสลิป…</div>';
  if(!slips[o.id])return '<div class="small muted">เปิดสลิปไม่ได้</div>';
  return small?`<button type="button" class="linkbtn" data-viewslip="${esc(o.id)}">ดูสลิป</button>`:`<button type="button" class="slipthumb" data-viewslip="${esc(o.id)}"><img src="${slips[o.id]}" alt="สลิปการโอนของ ${esc(o.id)}"><span>แตะเพื่อดูสลิป</span></button>`}
function showSlip(id){const d=slips[id];if(!slipOK(d))return;$('#dlgForm').innerHTML=`<h2>สลิปการโอน · ${esc(id)}</h2><img src="${d}" alt="สลิปการโอนของ ${esc(id)}" style="width:100%;height:auto;border-radius:12px"><p class="small muted">ยอดที่ต้องได้รับ ${baht(S.orders[id]?.total)}</p><div class="dlgbtns"><button type="button" data-close>ปิด</button></div>`;$('#dlg').showModal()}

/* ---------- storefront ---------- */
let cart=[];let sel={};const hidden=new Set();
let devOrders=[];try{devOrders=JSON.parse(sessionStorage.getItem('gohango_session_orders')||'[]')}catch(e){}
try{localStorage.removeItem('gohango_dev_orders')}catch(e){}
const addDevOrder=id=>{if(!devOrders.includes(id))devOrders.push(id);devOrders=devOrders.slice(-20);try{sessionStorage.setItem('gohango_session_orders',JSON.stringify(devOrders))}catch(e){}};
function openTrack(){$('#dlgForm').innerHTML=`<h2>ติดตามออเดอร์เดิม</h2><p class="small muted">กรอกเลขออเดอร์ และเบอร์โทร 4 ตัวท้ายที่ใช้ตอนสั่ง</p><div class="fgrid"><label>เลขออเดอร์<input id="tId" placeholder="เช่น O0012" autocomplete="off" required></label><label>เบอร์โทร 4 ตัวท้าย<input id="tPh" inputmode="numeric" maxlength="4" autocomplete="off" required></label></div><p class="err" id="dlgErr"></p><div class="dlgbtns"><button type="button" data-close>ยกเลิก</button><button class="pri" type="submit">ดูออเดอร์</button></div>`;
  dlgSave=async()=>{const id=$('#tId').value.trim().toUpperCase(),ph=$('#tPh').value.replace(/\D/g,'');const m=S.mine[id];
    if(!m||!S.orders[id]||ph.length!==4||String(m.phone||'').replace(/\D/g,'').slice(-4)!==ph)throw new Error('ไม่พบออเดอร์ หรือเบอร์โทรไม่ตรงกัน');
    addDevOrder(id);hidden.delete(id);location.hash='status';renderShop()};$('#dlg').showModal()}
const fillingsFor=m=>R.fillingsFor(ctx(),m);
const spicyOK=(fid,mid)=>R.spicyOK(ctx(),fid,mid);
const spicesFor=(fid,mid)=>R.spicesFor(ctx(),fid,mid);
function cartUsage(){const u={};cart.forEach(it=>addU(u,usage(it),it.qty));return u}
function feasible(it,qty=1){if(!yes(set().block_order_if_insufficient))return true;const st=stockMap();const u=addU(cartUsage(),usage(it),qty);for(const id in u){if(!S.ingredients[id])continue;if(u[id]>(st[id]??0)+1e-9)return false}return true}
function combos(m){const out=[];for(const f of fillingsFor(m))for(const z of act('sizes'))for(const s of spicesFor(f.id,m.id))out.push({menu_id:m.id,filling_id:f.id,size_id:z.id,spice_id:s.id});return out}
const menuOK=m=>combos(m).some(c=>feasible(c));
const DOT=['#c8553d','#8a5a2b','#e0a43a','#4f7d3a','#b8432f','#7d4f8a','#3a6f8a'];
function oni(shape,color){const sq=shape==='sq';const rice=sq?'<rect x="12" y="12" width="76" height="76" rx="22" fill="#fff" stroke="#ffc2cb" stroke-width="3"/>':'<path d="M50 8C62 8 92 70 92 80c0 8-6 12-14 12H22c-8 0-14-4-14-12C8 70 38 8 50 8z" fill="#fff" stroke="#ffc2cb" stroke-width="3"/>';
  const y=sq?40:50;return `<svg viewBox="0 0 100 100" aria-hidden="true">${rice}<circle cx="50" cy="${sq?22:26}" r="5" fill="${color}"/><ellipse cx="41" cy="${y}" rx="3.2" ry="4" fill="#2b1a1d"/><ellipse cx="59" cy="${y}" rx="3.2" ry="4" fill="#2b1a1d"/><circle cx="42.2" cy="${y-1.4}" r="1.1" fill="#fff"/><circle cx="60.2" cy="${y-1.4}" r="1.1" fill="#fff"/><ellipse cx="33" cy="${y+8}" rx="5" ry="3" fill="#ff9fb0" opacity=".85"/><ellipse cx="67" cy="${y+8}" rx="5" ry="3" fill="#ff9fb0" opacity=".85"/><path d="M45 ${y+6}q5 5 10 0" fill="none" stroke="#2b1a1d" stroke-width="2.2" stroke-linecap="round"/><rect x="30" y="${sq?62:66}" width="40" height="${sq?26:26}" rx="4" fill="#1c1b1b"/></svg>`}
const imgOK=p=>typeof p==='string'&&(/^\/?img\/[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$/.test(p)||(p.length<400000&&/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(p))||!!(window.GH_IMG_OK&&window.GH_IMG_OK(p)));
function imgOf(mid,sid){const im=S.menus[mid]?.images||{};if(sid)return imgOK(im[sid])?im[sid]:null;for(const z of act('sizes'))if(imgOK(im[z.id]))return im[z.id];return Object.values(im).find(imgOK)||null}
const FLAME=c=>`<svg viewBox="0 0 24 30" aria-hidden="true"><path d="M12 1c1 6 8 9 8 17a8 8 0 0 1-16 0c0-4 2-6 4-8 0 3 1 5 3 5-1-5 0-10 1-14z" fill="${c}"/><path d="M12 14c2 3 4 4 4 8a4 4 0 0 1-8 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 0-7z" fill="#ffd34d"/></svg>`;
function burst(btn,level){level=+level||0;if(level<=0||matchMedia('(prefers-reduced-motion:reduce)').matches)return;
  const r=btn.getBoundingClientRect();let fx=document.getElementById('fx');if(!fx){fx=document.createElement('div');fx.id='fx';fx.className='fx';document.body.appendChild(fx)}
  const n=Math.min(36,level*7),cols=['#ff7a1a','#f2b632','#d63e28','#ff4d2e'];
  for(let i=0;i<n;i++){const e=document.createElement('span');e.className='ember';const sz=10+Math.random()*(6+level*5);
    e.style.cssText=`left:${r.left+Math.random()*r.width}px;top:${r.top+r.height*.35}px;--s:${sz}px;--dx:${(Math.random()-.5)*(50+level*35)}px;--dy:${-(70+Math.random()*(70+level*70))}px;--r:${(Math.random()-.5)*50}deg;--d:${700+Math.random()*500+level*120}ms;animation-delay:${Math.random()*(120+level*40)}ms`;
    e.innerHTML=FLAME(cols[i%cols.length]);fx.appendChild(e);setTimeout(()=>e.remove(),2600)}}
function rainOnigiri(){if(matchMedia('(prefers-reduced-motion:reduce)').matches)return;
  let fx=document.getElementById('fx');if(!fx){fx=document.createElement('div');fx.id='fx';fx.className='fx';document.body.appendChild(fx)}
  const W=window.innerWidth,n=Math.min(34,Math.max(18,Math.round(W/28)));
  for(let i=0;i<n;i++){const e=document.createElement('span');e.className='drop';const sz=38+Math.random()*44;
    e.style.cssText=`left:${Math.random()*(W-sz)}px;--s:${sz}px;--dx:${(Math.random()-.5)*120}px;--r:${(Math.random()-.5)*540}deg;--d:${1700+Math.random()*1300}ms;animation-delay:${Math.random()*900}ms`;
    e.textContent='🍙';fx.appendChild(e);setTimeout(()=>e.remove(),4200)}}
const shapeOf=sid=>String(S.sizes[sid]?.name_th||'').includes('สี่เหลี่ยม')?'sq':'tri';
const dotOf=mid=>{const i=list('menus').findIndex(m=>m.id===mid);return DOT[(i<0?0:i)%DOT.length]};
function pickMenu(mid){const m={id:mid,...S.menus[mid]};const c=combos(m).find(x=>feasible(x));if(!c){toast('เมนูนี้วัตถุดิบไม่พอ');return}sel={...c,qty:1};renderShop();$('#builder').scrollIntoView({behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'auto':'smooth',block:'nearest'})}
function setOpt(k,v){const nx={...sel,[k]:v};if(k==='filling_id'){const sp=spicesFor(v,nx.menu_id);if(!sp.some(s=>s.id===nx.spice_id))nx.spice_id=sp[0]?.id}
  if(!feasible(nx,1))return;nx.qty=Math.max(1,Math.min(nx.qty,maxQty(nx)));sel=nx;renderShop()}
function maxQty(it){const lim=+set().max_qty_per_item||20;let q=0;while(q<lim&&feasible(it,q+1))q++;return q}

function renderShop(){
  const s=set();$('#shopName').textContent=shopTitle(s);{const tg=$('.tagline');if(tg){const t=shopTagline(s);tg.textContent=t;tg.hidden=!t}}renderContact();
  const q=queueNow(),[a,b]=waitRange(q);
  $('#qMini').textContent=ready?`คิวตอนนี้ ${q} คิว · สั่งตอนนี้รอประมาณ ${a}–${b} นาที`:'กำลังโหลด…';
  $('#openLine').innerHTML=openLineHtml();
  const ms=act('menus');
  $('#menuGrid').innerHTML=!ready?'<p class="muted">กำลังโหลดเมนู…</p>':ms.length?ms.map(m=>{const ok=menuOK(m);const minP=Math.min(...combos(m).map(price).concat([Infinity]));
    return `<button class="mcard${sel.menu_id===m.id?' on':''}" data-menu="${esc(m.id)}" ${ok?'':'disabled'}>${imgOf(m.id)?`<img src="${esc(imgOf(m.id))}" alt="${esc(m.name_th)}" loading="lazy">`:oni('tri',dotOf(m.id))}<span class="nm">${esc(m.name_th)}</span><span class="small muted">${esc(m.description||'')}</span><span class="pr">${ok?'เริ่ม '+baht(isFinite(minP)?minP:m.base_price):'หมดชั่วคราว'}</span></button>`}).join(''):'<p class="muted">ยังไม่มีเมนูที่เปิดขาย</p>';
  const bd=$('#builder');const m=S.menus[sel.menu_id];
  bd.hidden=!(m&&yes(m.active));
  if(!m||!yes(m.active)){sel={};bd.innerHTML=''}
  else{
    if(!feasible(sel,Math.max(1,sel.qty))){const c=combos({id:sel.menu_id,...m}).find(x=>feasible(x));if(c)sel={...c,qty:1};else{sel={};return renderShop()}}
    const fs=fillingsFor(m),zs=act('sizes'),ss=spicesFor(sel.filling_id,sel.menu_id);
    const grp=(title,k,arr,lab,extra=()=>'')=>`<h3>${title}</h3><div class="opts">${arr.map(o=>{const ok=feasible({...sel,[k]:o.id,...(k==='filling_id'&&!spicesFor(o.id,sel.menu_id).some(s=>s.id===sel.spice_id)?{spice_id:spicesFor(o.id,sel.menu_id)[0]?.id}:{})});const ap=+o.add_price||0;return `<button type="button" class="opt${sel[k]===o.id?' on':''}" data-k="${k}" data-v="${esc(o.id)}" ${ok?'':'disabled title="วัตถุดิบไม่พอ"'}>${esc(lab(o))}${extra(o)}${ap?` <span class="small">${ap>0?'+':''}${baht(ap)}</span>`:''}</button>`}).join('')}</div>`;
    const up=price(sel),mx=maxQty(sel);
    const bim=imgOf(sel.menu_id,sel.size_id);
    bd.innerHTML=`<div class="bld"><div>${bim?`<img class="bimg" src="${esc(bim)}" alt="${esc(m.name_th)} ขนาด${esc(S.sizes[sel.size_id]?.name_th||'')}">`:oni(shapeOf(sel.size_id),dotOf(sel.menu_id))}</div><div>
      <h2 style="margin-bottom:2px">${esc(m.name_th)}</h2><p class="small muted" style="margin:0 0 10px">${esc(m.description||'')}${m.allergens?' · สารก่อภูมิแพ้: '+esc(m.allergens):''}</p>
      ${fs.length>1?grp('2. เลือกไส้','filling_id',fs,o=>o.name_th):''}
      ${grp((fs.length>1?'3':'2')+'. ขนาด','size_id',zs,o=>o.name_th+(o.description?' ('+o.description+')':''))}
      ${spicyOK(sel.filling_id,sel.menu_id)?grp((fs.length>1?'4':'3')+'. ความเผ็ด','spice_id',ss,o=>o.name_th,o=>+o.level>0?`<span class="fl">${FLAME('#d63e28').repeat(Math.min(5,+o.level))}</span>`:''):''}
      <div class="pricebar"><div class="qty"><button type="button" data-q="-1" ${sel.qty<=1?'disabled':''} aria-label="ลดจำนวน">−</button><b>${sel.qty}</b><button type="button" data-q="1" ${sel.qty>=mx?'disabled':''} aria-label="เพิ่มจำนวน">+</button></div>
      <div><div class="small muted">${baht(up)} × ${sel.qty}</div><div class="big">${baht(up*sel.qty)}</div></div>
      <button class="pri" type="button" id="addCart">ใส่ตะกร้า</button></div></div></div>`}
  renderCart();renderMine();
  const n=cart.reduce((x,i)=>x+i.qty,0);const onOrder=shopPage()==='order';
  $('#cartBar').hidden=!(n&&onOrder);document.body.classList.toggle('hasbar',!!(n&&onOrder));
  $('#cbText').textContent=`ตะกร้า ${n} ชิ้น · ${baht(cart.reduce((x,i)=>x+price(i)*i.qty,0))}`;
}
const deliveryFee=sub=>R.deliveryFee(set(),sub);
function renderCart(){{const el=$('#dNote');if(el)el.hidden=true}
  const s=set();const el=$('#cartList');const msg=$('#ckMsg');
  $('#checkout').hidden=!cart.length;
  if(!cart.length){el.innerHTML='<p class="muted" style="margin:0">ยังไม่มีสินค้า เลือกเมนูได้เลย</p>';$('#confirmBtn').disabled=true;return}
  let bad=false;const st=stockMap();const u=cartUsage();for(const id in u)if(S.ingredients[id]&&u[id]>(st[id]??0)+1e-9)bad=true;
  if(!yes(s.block_order_if_insufficient))bad=false;
  const sub=cart.reduce((a,it)=>a+price(it)*it.qty,0),vat=sub*(+s.vat_rate||0)/100,q=queueNow(),[a,b]=waitRange(q),fee=deliveryFee(sub),fm=+s.free_delivery_min||0;
  el.innerHTML=cart.map((it,i)=>`<div class="ci"><div><b>${esc(label(it))}</b><div class="small muted">${baht(price(it))} × ${it.qty}</div></div><span>${baht(price(it)*it.qty)}</span><button type="button" data-rm="${i}" aria-label="ลบรายการ" title="ลบ">×</button></div>`).join('')+
   (vat?`<div class="small" style="display:flex;justify-content:space-between;margin-top:8px"><span>VAT ${fmt(s.vat_rate)}%</span><span>${baht(vat)}</span></div>`:'')+
   (+s.delivery_fee_flat||fm>0?`<div class="small" style="display:flex;justify-content:space-between;margin-top:8px"><span>ค่าส่ง</span><span>${fee?baht(fee):'ฟรี'}</span></div>${String(s.delivery_note||'').trim()?`<div class="small muted">*${esc(String(s.delivery_note).trim())}</div>`:''}${fm>0?`<div class="small muted">${sub>=fm?'ยอดถึง '+baht(fm)+' ส่งฟรี':'สั่งครบ '+baht(fm)+' ส่งฟรี (อีก '+baht(fm-sub)+')'}</div>`:''}`:'')+
   `<div class="tot"><span>รวม</span><span>${baht(sub+vat+fee)}</span></div><div class="small muted">คิวก่อนหน้า ${q} คิว · รอประมาณ ${a}–${b} นาที</div>`+
   (bad?'<div class="warnbox">วัตถุดิบบางอย่างเพิ่งหมด กรุณาลดจำนวนหรือลบบางรายการ</div>':'');
  const closedMsg='ร้านปิดรับออเดอร์ในขณะนี้',signMsg='กำลังเชื่อมต่อระบบ กรุณารอสักครู่';
  $('#confirmBtn').disabled=bad||!isOpen()||!uid;
  if(!uid)msg.textContent=signMsg;else if(!isOpen())msg.textContent=closedMsg;else if([closedMsg,signMsg].includes(msg.textContent))msg.textContent='';
}
function payBlock(o){const s=set();
  if(s.pay_mode!=='generated')return `<div class="qr poster"><img src="/pay_qr2.jpg" alt="QR สำหรับชำระเงินร้าน GOHANGO" width="600" height="851"></div><div class="payamt">โอน <b>${baht(o.total)}</b> <span class="small muted">กรอกยอดนี้ในแอปธนาคาร</span></div>`;
  const pl=ppPayload(s.promptpay_id,o.total);
  if(!pl)return `<div class="warnbox">ร้านยังไม่ได้ตั้งค่าเลขพร้อมเพย์ กรุณารอร้านติดต่อกลับ</div>`;
  const svg=qrSvg(pl);
  return `<div class="qr"><div class="pp">THAI QR · PromptPay</div>${svg||'<p class="small">โหลด QR ไม่สำเร็จ</p>'}<div style="font-family:Kanit;font-size:22px">${baht(o.total)}</div><div class="small">${esc(s.promptpay_name||s.shop_name)}</div></div>`}
const pendingSlip={},sending={};
async function sendSlip(id){const data=pendingSlip[id];if(!data){toast('กรุณาแนบสลิปก่อน');return}sending[id]=1;renderMine();
  try{await db.doc('customers/'+uid+'/slips/'+id).set({data,created_at:Date.now()});await GH_BACKEND.claimPayment(id);delete pendingSlip[id];toast('ส่งสลิปแล้ว ร้านกำลังตรวจสอบ')}
  catch(x){toast('ส่งสลิปไม่สำเร็จ กดยืนยันส่งอีกครั้ง')}finally{delete sending[id];renderMine()}}
const slipOK=d=>typeof d==='string'&&d.length<260000&&/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(d);
async function compressImg(file,steps=[[1100,.75],[1000,.6],[850,.55],[700,.5],[560,.45]],limit=180000){const url=URL.createObjectURL(file);try{
  const img=await new Promise((res,rej)=>{const i=new Image();i.onload=()=>res(i);i.onerror=rej;i.src=url});
  const draw=(mx,q)=>{const k=Math.min(1,mx/Math.max(img.naturalWidth,img.naturalHeight));const c=document.createElement('canvas');c.width=Math.round(img.naturalWidth*k);c.height=Math.round(img.naturalHeight*k);const x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,c.width,c.height);x.drawImage(img,0,0,c.width,c.height);return c.toDataURL('image/jpeg',q)};
  for(const[mx,q] of steps){const d=draw(mx,q);if(d.length<limit)return d}
  return draw(450,.4)}finally{URL.revokeObjectURL(url)}}
const FLOW=['awaiting_payment','pending','cooking','ready','completed'];
const FLOW_TH=['ชำระเงิน','รอคิว','กำลังทำ','พร้อมส่ง','จัดส่งแล้ว'];
const qt=o=>o.queued_at||o.created_at;
const aheadOf=o=>Object.entries(S.orders).filter(([id,x])=>id!==o.id&&qStatuses().includes(x.status)&&qt(x)<qt(o)).length;
const seen={};
function renderMine(){
  const el=$('#myOrder'),h=$('#sHero');const rm=matchMedia('(prefers-reduced-motion:reduce)').matches;
  const os=Object.keys(S.mine).filter(id=>devOrders.includes(id)&&S.orders[id]&&!hidden.has(id)).map(id=>({id,...S.orders[id],...S.mine[id]})).filter(o=>FLOW.slice(0,4).includes(o.status)||Date.now()-(o.updated_at||o.created_at)<6*3600e3).sort((a,b)=>b.created_at-a.created_at);
  for(const o of os){if(seen[o.id]==='awaiting_payment'&&o.status!=='awaiting_payment'&&o.status!=='cancelled'){toast('ร้านได้รับเงินแล้ว ออเดอร์ '+o.id+' เข้าคิวเรียบร้อย');if(shopPage()==='status')window.scrollTo({top:0,behavior:rm?'auto':'smooth'})}seen[o.id]=o.status}
  const active=os.filter(o=>FLOW.slice(0,4).includes(o.status));
  $('#goStatus').hidden=!active.length||shopPage()==='status';$('#goStatus').textContent=`ออเดอร์ของฉัน (${active.length})`;$('#trackBtn').hidden=!!active.length;
  if(!os.length){el.innerHTML='<div class="card" style="margin-top:20px"><p style="margin:0">ยังไม่มีออเดอร์ เลือกเมนูแล้วกดยืนยันการสั่งซื้อได้เลย</p></div>';h.innerHTML='<h1 style="margin:0">สถานะออเดอร์</h1>';return}
  const L=os[0];
  if(L.status==='awaiting_payment'){
    h.innerHTML=`<div class="lab">ออเดอร์ ${esc(L.id)} · ยอดโอน ${baht(L.total)}</div><h1 style="margin:4px 0 6px">${L.payment_status==='claimed'?'กำลังตรวจสอบการชำระเงิน':'สแกนจ่ายเพื่อเข้าคิว'}</h1><div class="lab">${L.payment_status==='claimed'?'เมื่อร้านยืนยัน หน้านี้จะไปหน้ารอคิวให้เอง':'สแกน QR แล้วแนบสลิป'}</div>`;
  }else{const aheadL=aheadOf(L);
    h.innerHTML=`<div class="lab">ออเดอร์ ${esc(L.id)}</div><h1 style="margin:4px 0 12px">${esc(ST_TH[L.status]||L.status)}</h1>`+(['pending','cooking'].includes(L.status)?`<div class="sg"><div><div class="lab">คิวก่อนหน้า</div><div class="big">${aheadL}</div></div><div><div class="lab">รอประมาณ</div><div class="big" style="font-size:clamp(34px,7vw,52px)">${esc(L.wait_min)}–${esc(L.wait_max)} นาที</div><div class="lab">เสร็จราว ${tstr(qt(L)+L.wait_min*60e3)}–${tstr(qt(L)+L.wait_max*60e3)} น.</div></div></div>`:L.status==='ready'?'<div class="lab" style="font-size:18px">กำลังจัดส่งถึงคุณ</div>':'');}
  el.innerHTML=os.map(o=>{const idx=FLOW.indexOf(o.status);const awaiting=o.status==='awaiting_payment';const isL=o===L;
    const pay=awaiting?`<div class="paysec">${payBlock(o)}${o.payment_status==='claimed'?`<div class="waitbox"><span class="spin" aria-hidden="true"></span>ส่งสลิปแล้ว รอร้านตรวจสอบ</div>`:pendingSlip[o.id]?`<div class="slipcheck"><p class="sc-t"><b>ตรวจสอบสลิปก่อนส่ง</b></p><p class="small">ดูให้แน่ใจว่ายอดโอน <b>${baht(o.total)}</b> และโอนเข้าบัญชีร้าน${set().promptpay_name?' ('+esc(set().promptpay_name)+')':''} ถูกต้อง</p><img src="${pendingSlip[o.id]}" alt="ตัวอย่างสลิปที่จะส่งให้ร้าน ออเดอร์ ${esc(o.id)}"><div class="sc-btns"><button type="button" class="pri" data-claim="${esc(o.id)}" ${sending[o.id]?'disabled':''}>${sending[o.id]?'กำลังส่งสลิป…':'ยืนยัน ส่งสลิปให้ร้าน'}</button><label class="slipbtn alt"><input class="vh" type="file" accept="image/*" data-slip="${esc(o.id)}">เปลี่ยนรูป</label><button type="button" class="linkbtn" data-slipdel="${esc(o.id)}">ลบรูปนี้</button></div></div>`:`<div class="slip"><label class="slipbtn"><input class="vh" type="file" accept="image/*" data-slip="${esc(o.id)}"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg> แนบสลิปการโอน</label><p class="small muted" style="margin:6px 0 0;text-align:center">เลือกรูปสลิป แล้วตรวจดูอีกครั้งก่อนกดส่ง</p></div>`}</div>`:'';
    const note=o.status==='cancelled'?'<span class="pill p-bad">ยกเลิกแล้ว</span>':o.status==='completed'?'<span class="pill p-ok">จัดส่งแล้ว</span>':'';
    const waitTxt=!isL&&['pending','cooking'].includes(o.status)?`<div class="small muted">รอประมาณ ${esc(o.wait_min)}–${esc(o.wait_max)} นาที · คิวก่อนหน้า ${aheadOf(o)}</div>`:'';
    const canCancel=awaiting&&o.payment_status==='unpaid';
    return `<div class="card mine">${pay}
     <div class="ohead"><b>${esc(o.id)}</b><span class="small muted">${tstr(o.created_at)} น.</span><span class="ototal">${baht(o.total)}</span>${note}</div>
     ${o.status==='cancelled'?'':`<div class="steps">${FLOW.map((s,i)=>`<div class="${i<idx?'done':i===idx?'now':''}">${FLOW_TH[i]}</div>`).join('')}</div>`}
     ${waitTxt}
     <div class="small">${(o.items||[]).map(it=>`${esc(it.label)} × ${esc(it.qty)}`).join(' · ')}${+o.delivery_fee?` · ค่าส่ง ${baht(o.delivery_fee)}`:''}</div>
     ${o.address?`<div class="small muted">ส่งถึง ${esc(o.address)}</div>`:''}
     ${!canCancel&&['awaiting_payment','pending','cooking'].includes(o.status)&&o.payment_status!=='unpaid'?'<div class="small muted">ต้องการยกเลิก กรุณาทักแชทร้าน</div>':''}
     <div class="kbtns" style="margin-top:10px">${chatBtn(o,'customer')}${contactLinks(set()).length?'<button type="button" class="linkbtn" data-contact>ติดต่อร้านช่องทางอื่น</button>':''}${canCancel?`<button type="button" class="linkbtn" data-ccancel="${esc(o.id)}">${armed==='cx'+o.id?'แตะอีกครั้งเพื่อยืนยันยกเลิก':'สั่งผิด? ยกเลิกออเดอร์'}</button>`:''}</div></div>`}).join('');
}
async function placeOrder(){
  const msg=$('#ckMsg'),btn=$('#confirmBtn');msg.textContent='';
  if(!db||!uid){msg.textContent='กำลังเชื่อมต่อระบบ กรุณารอสักครู่';return}
  if(!cart.length){msg.textContent='ยังไม่มีสินค้าในตะกร้า';return}
  const name=$('#cName').value.trim(),phone=$('#cPhone').value.trim(),address=$('#cAddr').value.trim();
  if(!name){msg.textContent='กรุณากรอกชื่อผู้รับ';$('#cName').focus();return}
  if(phone.replace(/\D/g,'').length<9){msg.textContent='กรุณากรอกเบอร์โทรให้ถูกต้อง';$('#cPhone').focus();return}
  if(!$('#cConsent').checked){msg.textContent='กรุณาติ๊กยินยอมการใช้ข้อมูลเพื่อจัดส่ง';$('#cConsent').focus();return}
  if(!isOpen()){msg.textContent='ร้านปิดรับออเดอร์ในขณะนี้';return}
  btn.disabled=true;btn.textContent='กำลังส่งออเดอร์…';
  try{
    /* price, stock check and stock deduction happen on the server (api/orders.js) */
    const oid=await GH_BACKEND.placeOrder({items:cart.map(it=>({menu_id:it.menu_id,filling_id:it.filling_id,size_id:it.size_id,spice_id:it.spice_id,qty:it.qty})),customer:{name,phone,address,note:$('#cNote').value.trim()},consent:true});
    addDevOrder(oid);
    cart=[];sel={};for(const f of ['#cName','#cPhone','#cAddr','#cNote'])$(f).value='';
    toast('สร้างออเดอร์ '+oid+' แล้ว สแกน QR เพื่อชำระเงิน');location.hash='status';renderShop();window.scrollTo(0,0);rainOnigiri();
  }catch(e){msg.textContent=e?.message||('ส่งออเดอร์ไม่สำเร็จ ('+(e?.code||e)+')')}
  finally{btn.textContent='ยืนยันการสั่งซื้อ';renderCart()}
}

/* ---------- back office ---------- */
let sub=(location.hash.match(/^#backoffice\/(\w+)/)||[])[1]||'kitchen',armed=null;const openRec=new Set();let costOpen=false;
const today=()=>dstr(Date.now());
const monthStart=()=>{const d=new Date();return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-01'};
/* page header used by every back-office tab */
const PH=(t,sub,act='')=>`<div class="pghead"><div><h1>${t}</h1>${sub?`<p class="pgsub">${sub}</p>`:''}</div>${act?`<div class="pgact">${act}</div>`:''}</div>`;
const tblBtn=k=>`<button type="button" class="ghost sm" data-tbl="${k}" aria-expanded="false">ดูเป็นตาราง</button>`;
const chartCard=(k,title,extra='')=>`<section class="card chart"><div class="chead"><h2>${title}</h2><div class="cact">${extra}${tblBtn(k)}</div></div><div class="cwrap" id="w_${k}"><canvas id="c_${k}" role="img"></canvas></div><p class="cempty" id="e_${k}" hidden></p><div class="ctbl" id="t_${k}" hidden></div><p class="csum" id="s_${k}"></p></section>`;
const SK={
 kitchen:PH('ออเดอร์สด','ออเดอร์ที่ต้องดำเนินการตอนนี้ หน้านี้อัปเดตเองอัตโนมัติ','<span class="muted small" id="kSummary"></span>')+
  `<div class="kcols"><div class="kcol"><h2 class="kw">รอชำระเงิน <span id="kwN">0</span></h2><div id="kWait"></div></div><div class="kcol"><h2 class="kp">รอคิว <span id="kpN">0</span></h2><div id="kPending"></div></div><div class="kcol"><h2 class="kc">กำลังทำ <span id="kcN">0</span></h2><div id="kCooking"></div></div><div class="kcol"><h2 class="kr">พร้อมส่ง <span id="krN">0</span></h2><div id="kReady"></div></div></div>`,
 dash:PH('แดชบอร์ด','สรุปยอดขาย กำไร และเมนูขายดีตามช่วงเวลาที่เลือก')+
  `<div class="card filters" role="group" aria-label="ตัวกรองแดชบอร์ด"><label>ช่วงเวลา<select id="dRange"><option value="today">วันนี้</option><option value="7" selected>7 วันล่าสุด</option><option value="30">30 วันล่าสุด</option><option value="month">เดือนนี้</option><option value="custom">กำหนดเอง</option></select></label><label>ตั้งแต่วันที่<input type="date" id="dFrom"></label><label>ถึงวันที่<input type="date" id="dTo"></label><label>นับออเดอร์<select id="dBasis"><option value="paid">ชำระเงินแล้วทั้งหมด</option><option value="completed">เฉพาะที่จัดส่งแล้ว</option></select></label></div>
  <div class="kpis" id="aKpi"></div>
  <div class="grid2">${chartCard('trend','ยอดขายและกำไรขั้นต้นรายวัน')}${chartCard('best','เมนูขายดี',`<label class="inl"><span class="vh">จัดอันดับตาม</span><select id="dBestBy"><option value="qty">ตามจำนวนชิ้น</option><option value="rev">ตามยอดขาย</option><option value="gp">ตามกำไรขั้นต้น</option></select></label>`)}${chartCard('hour','จำนวนออเดอร์ตามช่วงเวลาของวัน')}${chartCard('size','จำนวนชิ้นที่ขายตามขนาด')}</div>
  <div class="grid2"><section class="card"><div class="chead"><h2>% คงเหลือวัตถุดิบ</h2></div><div id="aBars"></div></section><section class="card"><div class="chead"><h2>วัตถุดิบใกล้หมด / หมด</h2></div><div id="aLow"></div></section></div>`,
 stock:PH('สต๊อกวัตถุดิบ','แก้ไขยอดคงเหลือและมูลค่า รับวัตถุดิบเข้า และบันทึกของเสีย','<button class="pri" data-new="ingredients">+ เพิ่มวัตถุดิบ</button>')+
  `<div class="kpis" id="sKpi"></div>
  <div class="card filters" role="group" aria-label="ตัวกรองสต๊อก"><label>ค้นหา<input type="search" id="sQ" placeholder="ชื่อ รหัส หมวด หรือผู้ขาย"></label><label>หมวด<select id="sCat"><option value="">ทุกหมวด</option></select></label><label>สถานะ<select id="sSt"><option value="">ทุกสถานะ</option><option value="p-bad">หมด</option><option value="p-warn">ใกล้หมด</option><option value="p-ok">ปกติ</option></select></label><label class="chk"><input type="checkbox" id="sInact"> แสดงที่ปิดใช้งาน</label></div>
  <div class="card tcard" id="aIng"></div>
  <h2 class="sech">ประวัติสต๊อกเข้า/ออก</h2>
  <div class="card filters" role="group" aria-label="ตัวกรองประวัติสต๊อก"><label>วัตถุดิบ<input type="search" id="mQ" placeholder="ชื่อวัตถุดิบหรือเลขอ้างอิง"></label><label>ประเภท<select id="mType"><option value="">ทุกประเภท</option>${Object.entries(MV_TH).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}</select></label><label>ตั้งแต่วันที่<input type="date" id="mFrom"></label><label>ถึงวันที่<input type="date" id="mTo"></label></div>
  <div class="card tcard" id="aMv"></div>`,
 menu:PH('เมนูและสูตร','จัดการเมนู ไส้ ขนาด ระดับความเผ็ด สูตร และรูปอาหาร','<button class="pri" data-new="menus">+ เพิ่มเมนู</button>')+
  `<div class="card filters" role="group" aria-label="ตัวกรองเมนู"><label>ค้นหา<input type="search" id="nQ" placeholder="ชื่อเมนู ไส้ ขนาด หรือระดับเผ็ด"></label><label>สถานะ<select id="nSt"><option value="">ทั้งหมด</option><option value="Y">เปิดขาย</option><option value="N">ปิดขาย</option></select></label></div>
  <h2 class="sech">เมนู (ตัวข้าวปั้น)</h2><div class="card tcard" id="aMenus"></div>
  <div class="sechead"><h2 class="sech">ไส้</h2><button data-new="fillings">+ เพิ่มไส้</button></div><div class="card tcard" id="aFill"></div>
  <div class="grid2"><div><div class="sechead"><h2 class="sech">ขนาด</h2><button data-new="sizes">+ เพิ่มขนาด</button></div><div class="card tcard" id="aSizes"></div></div><div><div class="sechead"><h2 class="sech">ระดับความเผ็ด</h2><button data-new="spices">+ เพิ่มระดับ</button></div><div class="card tcard" id="aSpice"></div></div></div>`,
 cost:PH('ต้นทุนต่อชิ้น','ราคาขาย ต้นทุนวัตถุดิบตามสูตร ต้นทุนอื่น และกำไรของสินค้าแต่ละแบบ')+
  `<section class="card"><div class="chead"><h2>ต้นทุนอื่นต่อชิ้น</h2><button class="pri" type="button" id="xcSave">บันทึกต้นทุนอื่น</button></div><p class="small muted" style="margin:0 0 10px">ค่าใช้จ่ายต่อชิ้นที่ไม่ได้อยู่ในสูตร เช่น กล่อง ถุง ฉลาก ซอส ระบบจะบวกเข้ากับต้นทุนวัตถุดิบทุกครั้งที่คิดต้นทุนและกำไร</p><div class="xcgrid" id="aXc"></div><p class="err" id="xcErr" role="alert"></p></section>
  <div class="card filters" role="group" aria-label="ตัวกรองต้นทุน"><label>ค้นหา<input type="search" id="cQ" placeholder="ชื่อเมนูหรือไส้"></label><label>ขนาด<select id="cSize"><option value="">ทุกขนาด</option></select></label><label>เรียงตาม<select id="cSort"><option value="gp_desc">กำไร/ชิ้น มาก → น้อย</option><option value="gp_asc">กำไร/ชิ้น น้อย → มาก</option><option value="pct_asc">% กำไร น้อย → มาก</option><option value="name">ชื่อสินค้า</option></select></label><label class="chk"><input type="checkbox" id="cAct" checked> เฉพาะที่เปิดขาย</label></div>
  <div class="card tcard" id="aCost"></div>`,
 orders:PH('ประวัติออเดอร์','ค้นหาและกรองออเดอร์ทั้งหมด พร้อมข้อมูลลูกค้าและยอดเงิน','<button type="button" id="oCsv">ส่งออกไฟล์ CSV</button>')+
  `<div class="card filters" role="group" aria-label="ตัวกรองออเดอร์"><label>ค้นหา<input type="search" id="oQ" placeholder="เลขออเดอร์ ชื่อ เบอร์ หรือเมนู"></label><label>ตั้งแต่วันที่<input type="date" id="oFrom"></label><label>ถึงวันที่<input type="date" id="oTo"></label><label>สถานะ<select id="oSt"><option value="">ทุกสถานะ</option>${Object.entries(ST_TH).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}</select></label><label>การชำระเงิน<select id="oPay"><option value="">ทั้งหมด</option>${Object.entries(PAY_TH).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}</select></label></div>
  <div class="kpis" id="oSum"></div><div class="card" id="aOrders"></div>`,
 money:PH('กำไร / ขาดทุน','สรุปผลประกอบการตามช่วงวันที่ และบันทึกค่าใช้จ่ายร้าน')+
  `<div class="card filters" role="group" aria-label="ช่วงวันที่"><label>ตั้งแต่วันที่<input type="date" id="pFrom"></label><label>ถึงวันที่<input type="date" id="pTo"></label></div>
  <div class="grid2"><section class="card"><div class="chead"><h2>สรุปกำไร / ขาดทุน</h2></div><div id="aPnl"></div></section>
  <section class="card"><div class="chead"><h2>บันทึกค่าใช้จ่ายร้าน</h2></div><form id="exForm" style="display:grid;gap:10px"><div class="fgrid"><label>วันที่<input type="date" id="exDate" required></label><label>หมวด<input id="exCat" list="exCats" required placeholder="เช่น ค่าเช่า"></label><label>จำนวนเงิน (บาท)<input id="exAmt" type="number" min="0" step="0.01" required inputmode="decimal"></label><label>คงที่/ผันแปร<select id="exType"><option>คงที่</option><option>ผันแปร</option></select></label></div><label>รายละเอียด<input id="exDesc"></label><button class="pri">บันทึกค่าใช้จ่าย</button></form><datalist id="exCats"><option>ค่าเช่า<option>ค่าแรง<option>ค่าน้ำ/ไฟ<option>ค่าแก๊ส<option>ค่าส่ง<option>การตลาด<option>บรรจุภัณฑ์<option>อื่น ๆ</datalist></section></div>
  <h2 class="sech">รายการค่าใช้จ่าย (ตามช่วงวันที่ด้านบน)</h2>
  <div class="card filters" role="group" aria-label="ตัวกรองค่าใช้จ่าย"><label>ค้นหา<input type="search" id="eQ" placeholder="หมวดหรือรายละเอียด"></label><label>ประเภท<select id="eType"><option value="">ทั้งหมด</option><option>คงที่</option><option>ผันแปร</option></select></label></div>
  <div class="card tcard" id="aEx"></div>`,
 settings:PH('ตั้งค่าร้าน','แบรนด์ ช่องทางติดต่อ เวลาเปิดปิด และค่าตั้งระบบ')+
  `<div class="grid2"><section class="card"><div class="chead"><h2>แบรนด์ร้าน (โลโก้ · ชื่อ · คำโปรย)</h2><button type="button" class="pri" id="editBrand">แก้ไข</button></div><div id="aBrand"></div></section>
  <section class="card"><div class="chead"><h2>ช่องทางติดต่อร้าน</h2><button type="button" class="pri" id="editContact">แก้ไข</button></div><div id="aContact"></div></section></div>
  <section class="card"><div class="chead"><h2>เวลาเปิด-ปิดรับออเดอร์</h2></div><div id="aHours"></div></section>
  <section class="card"><div class="chead"><h2>ค่าตั้งระบบ</h2><button type="button" id="editSet">แก้ไขค่าตั้ง</button></div><div class="tcard" id="aSet"></div></section>
  <section class="card danger-zone" id="clearZone" hidden><div class="chead"><div><h2>ล้างประวัติออเดอร์ (ช่วงทดสอบระบบ)</h2><p class="small muted" style="margin:4px 0 0">ลบออเดอร์ทั้งหมด พร้อมข้อมูลลูกค้า สลิป และแชทของออเดอร์ · ไม่ลบเมนู สูตร วัตถุดิบ การรับของเข้า ค่าใช้จ่าย และบัญชีผู้ใช้ · เฉพาะเจ้าของร้าน</p></div><button type="button" class="danger" id="clearOrders">ล้างประวัติออเดอร์…</button></div></section>`
};
const daysAgo=n=>dstr(Date.now()-n*864e5);
function openSub(s){if(!SK[s])s='kitchen';sub=s;destroyCharts();
  document.querySelectorAll('#subnav button').forEach(b=>{const on=b.dataset.sub===s;b.classList.toggle('on',on);if(on)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current')});
  const app=$('#backApp');if(app)app.dataset.tab=s;$('#adminBody').innerHTML=SK[s];
  if(s==='dash')setRange('7');
  if(s==='orders'){$('#oFrom').value=daysAgo(6);$('#oTo').value=today()}
  if(s==='stock'){$('#mFrom').value=daysAgo(29);$('#mTo').value=today()}
  if(s==='money'){$('#pFrom').value=monthStart();$('#pTo').value=today();$('#exDate').value=today()}
  try{history.replaceState(null,'','#backoffice/'+s)}catch(e){}
  refreshBack();$('#adminBody').focus?.({preventScroll:true})}
function setRange(v){const r=$('#dRange');if(!r)return;r.value=v;const t=today();
  const map={today:[t,t],'7':[daysAgo(6),t],'30':[daysAgo(29),t],month:[monthStart(),t]};if(map[v]){$('#dFrom').value=map[v][0];$('#dTo').value=map[v][1]}}
const yn=v=>yes(v)?'<span class="pill p-ok">ใช้งาน</span>':'<span class="pill">ปิด</span>';
const iname=id=>S.ingredients[id]?.name||id;
function recipeFor(x,kind,z){const bz=x.recipe_by_size;if(bz&&Array.isArray(bz[z.id]))return{rows:bz[z.id],calc:false};
  const rm=+z.rice_multiplier||1,fm=+z.filling_multiplier||1;return{rows:(x.recipe||[]).map(r=>({ingredient_id:r.ingredient_id,qty:Math.round(r.qty*(kind==='menus'?(r.scale==='fixed'?1:rm):fm)*1000)/1000})),calc:true}}
const sizeHeads=()=>list('sizes').map(z=>`<th>สูตร ${esc(z.name_th)} (${esc(z.id)})</th>`).join('');
const sizeCells=(x,kind)=>list('sizes').map(z=>{const r=recipeFor(x,kind,z);return `<td class="small rcell">${r.rows.length?r.rows.map(q=>`<div>${esc(iname(q.ingredient_id))} <b>${fmt(q.qty,3)}</b> ${esc(S.ingredients[q.ingredient_id]?.usage_unit||'')}</div>`).join(''):'<span class="muted">ยังไม่มีสูตร</span>'}${r.calc?'<div class="muted">(คำนวณจากตัวคูณ)</div>':''}</td>`}).join('');
const recipeCell=x=>{const bz=x.recipe_by_size;if(bz&&Object.keys(bz).length)return list('sizes').filter(z=>Array.isArray(bz[z.id])).map(z=>`<div><b>${esc(z.name_th)}:</b> ${recipeTxt(bz[z.id])}</div>`).join('');return recipeTxt(x.recipe)+'<div class="muted">(สูตรขนาด M คูณตามขนาด)</div>'};
const recipeTxt=r=>(r||[]).map(x=>`${esc(iname(x.ingredient_id))} ${fmt(x.qty)}${esc(S.ingredients[x.ingredient_id]?.usage_unit||'')}${x.scale==='fixed'?' (คงที่)':''}`).join(', ')||'<span class="muted">ยังไม่มีสูตร</span>';
function salesIn(from,to,st=['completed']){return list('orders').filter(o=>st.includes(o.status)&&dstr(o.created_at)>=from&&dstr(o.created_at)<=to)}
function custHtml(o){const p=pv(o);if(!(o.id in priv))return '<div class="small muted">กำลังโหลดข้อมูลลูกค้า…</div>';
  return `<div><b>${esc(p.customer_name||'-')}</b>${p.phone?' · '+esc(p.phone):''}</div>${p.address?`<div class="addr">${esc(p.address)}</div>`:''}${p.note?`<div class="warnbox">${esc(p.note)}</div>`:''}`}
function renderKitchen(){
  const os=list('orders').sort((a,b)=>qt(a)-qt(b));
  const card=o=>{needPriv(o);return `<div class="card ko"><div class="top"><b>${esc(o.id)}</b><span class="small muted">${tstr(o.created_at)} น.</span></div>
   ${custHtml(o)}
   ${'delivery_fee' in o?`<div class="small" style="margin-top:6px">ค่าส่ง ${+o.delivery_fee?baht(o.delivery_fee):'ฟรี'}</div>`:''}
   <ul>${(o.items||[]).map(it=>`<li><b>${esc(it.qty)}×</b> ${esc(it.label)}</li>`).join('')}</ul>
   <div class="small" style="margin-bottom:8px">${baht(o.total)} · สแกนจ่าย · <span class="pill ${PAY_CL[o.payment_status]||'p-warn'}">${esc(PAY_TH[o.payment_status]||o.payment_status)}</span>${slipHtml(o)}</div>
   <div class="kbtns">${o.status==='awaiting_payment'?(o.payment_status==='claimed'?`<button class="pri" data-paid="${esc(o.id)}">ยืนยันรับเงิน · เข้าคิว</button>`:`<span class="pill">รอลูกค้าส่งสลิป</span>`):o.status==='pending'?`<button class="pri" data-st="cooking" data-o="${esc(o.id)}">เริ่มทำ</button>`:o.status==='cooking'?`<button class="pri" data-st="ready" data-o="${esc(o.id)}">ทำเสร็จ · พร้อมส่ง</button>`:`<button class="dark" data-st="completed" data-o="${esc(o.id)}">จัดส่งแล้ว</button>`}
   ${o.payment_status==='claimed'&&o.status!=='awaiting_payment'?`<button data-paid="${esc(o.id)}">ตรวจยอดเงินแล้ว</button>`:''}
   ${chatBtn(o,'shop')}
   ${o.status!=='ready'?`<button data-cancel="${esc(o.id)}">${armed===o.id?'กดอีกครั้งเพื่อยกเลิก':'ยกเลิก'}</button>`:''}</div></div>`};
  for(const[st,el,n] of [['awaiting_payment','#kWait','#kwN'],['pending','#kPending','#kpN'],['cooking','#kCooking','#kcN'],['ready','#kReady','#krN']]){const a=os.filter(o=>o.status===st);$(n).textContent=a.length;$(el).innerHTML=a.map(card).join('')||'<p class="muted small" style="padding:8px">ไม่มีออเดอร์</p>'}
  const done=os.filter(o=>o.status==='completed'&&dstr(o.created_at)===today()).length;
  $('#kSummary').textContent=`จัดส่งแล้ววันนี้ ${done} ออเดอร์`;
}
async function confirmPay(oid,b){const o=S.orders[oid];if(!o)return;if(o.payment_status!=='claimed'){toast('ลูกค้ายังไม่ได้กดส่งสลิป ยืนยันรับเงินไม่ได้');return}b.disabled=true;const now=Date.now();
  const patch={payment_status:'paid',paid_at:now,updated_at:now};
  if(o.status==='awaiting_payment'){const q=Object.entries(S.orders).filter(([id,x])=>id!==oid&&qStatuses().includes(x.status)).length;const[a,c]=waitRange(q);Object.assign(patch,{status:'pending',queued_at:now,queue_ahead:q,wait_min:a,wait_max:c})}
  try{await db.doc('queue/'+oid).update(patch);toast(oid+(patch.status?' รับเงินแล้ว เข้าคิว':' ตรวจยอดเงินแล้ว'))}catch(e){b.disabled=false;toast('บันทึกไม่สำเร็จ')}}
async function setStatus(oid,st,byCustomer){
  const o=S.orders[oid];if(!o)return;const s=set();const now=Date.now();const patch={status:st,updated_at:now};
  try{
    if(st==='ready')patch.ready_at=now;if(st==='completed')patch.completed_at=now;if(st==='cancelled'){patch.cancelled_at=now;patch.cancelled_by=byCustomer?'customer':'shop'}
    if(st==='completed'&&!o.stock_deducted){await db.doc('movements/MV-'+oid+'-SALE').set({created_at:now,type:'SALE',ref_id:oid,note:'ตัดสต๊อกเมื่อทำออเดอร์เสร็จ',lines:moveLines(itemsUsage(o.items||[]),S.ingredients,-1)});patch.stock_deducted=true}
    if(st==='cancelled'&&o.stock_deducted&&!o.stock_returned&&yes(s.restore_stock_on_cancel)){const sale=S.movements['MV-'+oid+'-SALE'];const lines=sale?(sale.lines||[]).map(l=>({...l,qty_change:r2(-l.qty_change)})):moveLines(itemsUsage(o.items||[]),S.ingredients,1);
      await db.doc('movements/MV-'+oid+'-RETURN').set({created_at:now,type:'RETURN',ref_id:oid,note:'คืนวัตถุดิบจากออเดอร์ที่ยกเลิก',lines});patch.stock_returned=true}
    await db.doc('queue/'+oid).update(patch);toast(byCustomer?'ยกเลิกออเดอร์ '+oid+' แล้ว':oid+' → '+ST_TH[st]);
  }catch(e){toast('บันทึกไม่สำเร็จ: '+(e?.message||e?.code||e))}
}
/* ---------- charts (Chart.js, self-hosted in /vendor) ---------- */
const CHC={s1:'#b3263c',s2:'#257de0',ink:'#1f2328',muted:'#5b6370',grid:'#eceef1'};
const charts={};
function destroyCharts(){for(const k in charts){try{charts[k].destroy()}catch(e){}delete charts[k]}}
const endLabels={id:'endLabels',afterDatasetsDraw(c,_,o){if(!o||!o.fmt)return;const x=c.ctx;x.save();x.font='500 12px "Noto Sans Thai",sans-serif';x.fillStyle=CHC.ink;const horiz=c.options.indexAxis==='y';
  c.getDatasetMeta(0).data.forEach((bar,i)=>{const v=c.data.datasets[0].data[i];if(!v)return;const t=o.fmt(v);if(horiz){x.textAlign='left';x.textBaseline='middle';x.fillText(t,bar.x+6,bar.y)}else{x.textAlign='center';x.textBaseline='bottom';x.fillText(t,bar.x,bar.y-4)}});x.restore()}};
function drawChart(k,cfg,summary){const el=$('#c_'+k),w=$('#w_'+k),em=$('#e_'+k);if(!el)return;
  const empty=!cfg;w.hidden=empty;em.hidden=!empty;if(empty){em.textContent='ยังไม่มีข้อมูลในช่วงเวลานี้ ลองเลือกช่วงเวลาที่กว้างขึ้น';if(charts[k]){charts[k].destroy();delete charts[k]}$('#s_'+k).textContent='';return}
  el.setAttribute('aria-label',summary);$('#s_'+k).textContent=summary;
  if(!window.Chart){em.hidden=false;em.textContent='โหลดตัวแสดงกราฟไม่สำเร็จ ดูข้อมูลได้จากปุ่ม "ดูเป็นตาราง"';w.hidden=true;return}
  const rm=matchMedia('(prefers-reduced-motion:reduce)').matches;
  Chart.defaults.font.family='"Noto Sans Thai","IBM Plex Sans Thai",sans-serif';Chart.defaults.font.size=12;Chart.defaults.color=CHC.muted;
  cfg.options=Object.assign({responsive:true,maintainAspectRatio:false,animation:rm?false:{duration:250}},cfg.options||{});
  const c=charts[k];if(c&&c.canvas===el&&c.config.type===cfg.type){c.data=cfg.data;c.options=cfg.options;c.update(rm?'none':undefined);return}
  if(c)c.destroy();charts[k]=new Chart(el,{...cfg,plugins:[endLabels]})}
function tableHtml(head,rows){return `<div class="tscroll"><table><thead><tr>${head.map((h,i)=>`<th${i?' class="num"':''}>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map((v,i)=>`<td${i?' class="num"':''}>${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`}
const axisY=(fmtFn,int)=>({beginAtZero:true,grid:{color:CHC.grid},border:{display:false},ticks:{callback:v=>int&&!Number.isInteger(v)?'':fmtFn(v),maxTicksLimit:6,...(int?{precision:0}:{})}});
const axisX={grid:{display:false},border:{color:CHC.grid},ticks:{autoSkip:true,maxRotation:0}};

/* ---------- dashboard numbers ---------- */
const PAID_ST=['pending','cooking','ready','completed'];
function ordersFor(from,to,basis){return list('orders').filter(o=>(basis==='completed'?o.status==='completed':PAID_ST.includes(o.status))&&dstr(o.created_at)>=from&&dstr(o.created_at)<=to)}
const sumBy=(os,f)=>os.reduce((a,o)=>a+(+f(o)||0),0);
const gpOf=o=>(+o.subtotal||0)-(+o.cost||0);
const pcsOf=o=>(o.items||[]).reduce((a,i)=>a+(+i.qty||0),0);
function dayList(from,to){const out=[];let d=new Date(from+'T00:00:00');const end=new Date(to+'T00:00:00');while(d<=end&&out.length<400){out.push(dstr(d));d.setDate(d.getDate()+1)}return out}
const dlabel=d=>{const[y,m,dd]=d.split('-');return +dd+'/'+ +m};
function deltaTxt(cur,prev){if(!prev)return cur?'ช่วงก่อนหน้าไม่มียอด':'';const p=(cur-prev)/Math.abs(prev)*100;return (p>=0?'▲ เพิ่มขึ้น ':'▼ ลดลง ')+fmt(Math.abs(p),1)+'% จากช่วงก่อนหน้า'}
function renderDash(st,ings){
  let f=$('#dFrom').value,t=$('#dTo').value;if(!f||!t){setRange('7');f=$('#dFrom').value;t=$('#dTo').value}if(f>t)[f,t]=[t,f];
  const basis=$('#dBasis').value;const os=ordersFor(f,t,basis);
  const days=dayList(f,t),n=days.length;const pf=dstr(new Date(f+'T00:00:00').getTime()-n*864e5),pt=dstr(new Date(f+'T00:00:00').getTime()-864e5);const prev=ordersFor(pf,pt,basis);
  const K=(os)=>({sales:sumBy(os,o=>o.subtotal),gp:sumBy(os,gpOf),n:os.length,pcs:sumBy(os,pcsOf)});const a=K(os),b=K(prev);
  const unpaid=list('orders').filter(o=>o.status==='awaiting_payment').length;
  const kpi=(l,v,d,hint)=>`<div class="kpi"><span>${l}</span><b>${esc(v)}</b>${d?`<small class="${d.startsWith('▼')?'dn':'up'}">${esc(d)}</small>`:''}${hint?`<small>${esc(hint)}</small>`:''}</div>`;
  $('#aKpi').innerHTML=kpi('ยอดขาย (ไม่รวมค่าส่ง)',baht(a.sales),deltaTxt(a.sales,b.sales))+kpi('กำไรขั้นต้น',baht(a.gp),deltaTxt(a.gp,b.gp))+kpi('อัตรากำไรขั้นต้น',a.sales?fmt(a.gp/a.sales*100,1)+'%':'–')+kpi('จำนวนออเดอร์',a.n+' ออเดอร์',deltaTxt(a.n,b.n))+kpi('จำนวนชิ้นที่ขาย',a.pcs+' ชิ้น')+kpi('ยอดเฉลี่ยต่อออเดอร์',a.n?baht(a.sales/a.n):'–')+kpi('ออเดอร์ที่รอ (รอคิว + กำลังทำ)',String(queueNow()),'',unpaid?`รอชำระเงินอีก ${unpaid} ออเดอร์`:'');
  // trend
  const byDay={};days.forEach(d=>byDay[d]={s:0,g:0,n:0});os.forEach(o=>{const d=dstr(o.created_at);if(byDay[d]){byDay[d].s+=+o.subtotal||0;byDay[d].g+=gpOf(o);byDay[d].n++}});
  const tRows=days.map(d=>[dlabel(d),baht(byDay[d].s),baht(byDay[d].g),String(byDay[d].n)]);
  const best=days.reduce((m,d)=>byDay[d].s>(byDay[m]?.s??-1)?d:m,days[0]);
  drawChart('trend',n<2||!os.length?null:{type:'line',data:{labels:days.map(dlabel),datasets:[{label:'ยอดขาย',data:days.map(d=>r2(byDay[d].s)),borderColor:CHC.s1,backgroundColor:CHC.s1,borderWidth:2,pointRadius:n>31?0:3,pointHoverRadius:5,tension:0},{label:'กำไรขั้นต้น',data:days.map(d=>r2(byDay[d].g)),borderColor:CHC.s2,backgroundColor:CHC.s2,borderWidth:2,borderDash:[6,4],pointRadius:n>31?0:3,pointStyle:'rectRot',pointHoverRadius:5,tension:0}]},
    options:{interaction:{mode:'index',intersect:false},plugins:{legend:{display:true,position:'top',align:'start',labels:{usePointStyle:true,boxWidth:8,boxHeight:8,pointStyleWidth:10,padding:14,color:CHC.ink}},tooltip:{callbacks:{label:c=>' '+c.dataset.label+' '+baht(c.parsed.y)}}},scales:{x:axisX,y:axisY(v=>'฿'+fmt(v,0))}}},
    os.length?`ยอดขายรวม ${baht(a.sales)} กำไรขั้นต้น ${baht(a.gp)} วันที่ขายได้มากที่สุดคือ ${dlabel(best)} (${baht(byDay[best].s)})`:'');
  if(n<2&&os.length){$('#e_trend').hidden=false;$('#e_trend').textContent='ช่วงเวลาสั้นเกินไปสำหรับกราฟแนวโน้ม เลือก 7 วันหรือมากกว่า หรือดูตัวเลขสรุปด้านบน'}
  $('#t_trend').innerHTML=tableHtml(['วันที่','ยอดขาย','กำไรขั้นต้น','ออเดอร์'],tRows);
  // best sellers
  const by=$('#dBestBy').value;const agg={};os.forEach(o=>(o.items||[]).forEach(it=>{const k=S.menus[it.menu_id]?.name_th||it.label||it.menu_id;const g=agg[k]||(agg[k]={qty:0,rev:0,gp:0});g.qty+=+it.qty||0;g.rev+=(+it.unit_price||0)*(+it.qty||0);g.gp+=((+it.unit_price||0)-(+it.unit_cost||0))*(+it.qty||0)}));
  const rank=Object.entries(agg).sort((x,y)=>y[1][by]-x[1][by]).slice(0,10);const vf=by==='qty'?v=>fmt(v,0)+' ชิ้น':v=>baht(v);
  drawChart('best',rank.length?{type:'bar',data:{labels:rank.map(r=>r[0]),datasets:[{label:by==='qty'?'จำนวนชิ้น':by==='rev'?'ยอดขาย':'กำไรขั้นต้น',data:rank.map(r=>r2(r[1][by])),backgroundColor:CHC.s1,borderRadius:4,borderSkipped:'start',maxBarThickness:24}]},
    options:{indexAxis:'y',layout:{padding:{right:70}},plugins:{legend:{display:false},endLabels:{fmt:vf},tooltip:{callbacks:{label:c=>' '+vf(c.parsed.x)}}},scales:{x:{...axisY(v=>by==='qty'?fmt(v,0):'฿'+fmt(v,0),by==='qty'),grid:{color:CHC.grid}},y:{grid:{display:false},border:{color:CHC.grid},ticks:{color:CHC.ink}}}}}:null,
    rank.length?`อันดับ 1 คือ ${rank[0][0]} (${vf(rank[0][1][by])})`+(rank[1]?` รองลงมาคือ ${rank[1][0]} (${vf(rank[1][1][by])})`:''):'');
  $('#t_best').innerHTML=tableHtml(['เมนู','จำนวนชิ้น','ยอดขาย','กำไรขั้นต้น'],rank.map(([k,g])=>[esc(k),fmt(g.qty,0),baht(g.rev),baht(g.gp)]));
  // by hour
  const hrs=Array(24).fill(0);os.forEach(o=>hrs[new Date(o.created_at).getHours()]++);let h0=hrs.findIndex(v=>v>0),h1=23-[...hrs].reverse().findIndex(v=>v>0);if(h0<0){h0=8;h1=20}h0=Math.max(0,Math.min(h0,8));h1=Math.min(23,Math.max(h1,20));
  const hl=[];for(let h=h0;h<=h1;h++)hl.push(h);const peak=hl.reduce((m,h)=>hrs[h]>hrs[m]?h:m,hl[0]);
  drawChart('hour',os.length?{type:'bar',data:{labels:hl.map(h=>pad(h)+':00'),datasets:[{label:'ออเดอร์',data:hl.map(h=>hrs[h]),backgroundColor:CHC.s1,borderRadius:4,borderSkipped:'start',maxBarThickness:24}]},
    options:{layout:{padding:{top:20}},plugins:{legend:{display:false},endLabels:{fmt:v=>String(v)},tooltip:{callbacks:{title:c=>c[0].label+' น.',label:c=>' '+c.parsed.y+' ออเดอร์'}}},scales:{x:axisX,y:axisY(v=>fmt(v,0),true)}}}:null,
    os.length?`ช่วงที่มีออเดอร์มากที่สุดคือ ${pad(peak)}:00–${pad(peak)}:59 น. (${hrs[peak]} ออเดอร์)`:'');
  $('#t_hour').innerHTML=tableHtml(['ช่วงเวลา','จำนวนออเดอร์'],hl.map(h=>[pad(h)+':00–'+pad(h)+':59',String(hrs[h])]));
  // by size
  const sz={};os.forEach(o=>(o.items||[]).forEach(it=>{const k=S.sizes[it.size_id]?.name_th||it.size_id;sz[k]=(sz[k]||0)+(+it.qty||0)}));const sr=Object.entries(sz).sort((x,y)=>y[1]-x[1]);const tot=sr.reduce((x,r)=>x+r[1],0);
  drawChart('size',sr.length?{type:'bar',data:{labels:sr.map(r=>r[0]),datasets:[{label:'จำนวนชิ้น',data:sr.map(r=>r[1]),backgroundColor:CHC.s1,borderRadius:4,borderSkipped:'start',maxBarThickness:24}]},
    options:{indexAxis:'y',layout:{padding:{right:90}},plugins:{legend:{display:false},endLabels:{fmt:v=>fmt(v,0)+' ชิ้น ('+fmt(v/tot*100,0)+'%)'},tooltip:{callbacks:{label:c=>' '+fmt(c.parsed.x,0)+' ชิ้น'}}},scales:{x:axisY(v=>fmt(v,0),true),y:{grid:{display:false},border:{color:CHC.grid},ticks:{color:CHC.ink}}}}}:null,
    sr.length?sr.map(r=>`${r[0]} ${fmt(r[1],0)} ชิ้น (${fmt(r[1]/tot*100,0)}%)`).join(' · '):'');
  $('#t_size').innerHTML=tableHtml(['ขนาด','จำนวนชิ้น','สัดส่วน'],sr.map(r=>[esc(r[0]),fmt(r[1],0),fmt(r[1]/tot*100,1)+'%']));
  // stock health
  const low=ings.filter(i=>yes(i.active)&&(st[i.id]??0)<=(+i.min_stock||0));
  $('#aBars').innerHTML=ings.filter(i=>yes(i.active)).map(i=>{const c=st[i.id]??0,p=+i.par_stock>0?c/i.par_stock:0;const[l,cl]=stockState(i,c);return `<div class="bar" title="${esc(fmt(c))} / ${esc(fmt(i.par_stock))} ${esc(i.usage_unit)}"><span>${esc(i.name)}</span><span class="tr"><span class="fl ${cl==='p-bad'?'b':cl==='p-warn'?'w':''}" style="width:${Math.max(0,Math.min(100,p*100))}%"></span></span><span class="num">${fmt(p*100,0)}%${cl!=='p-ok'?' · '+l:''}</span></div>`}).join('')||'<p class="muted">ยังไม่มีวัตถุดิบ</p>';
  $('#aLow').innerHTML=low.length?low.map(i=>{const[l,c]=stockState(i,st[i.id]??0);return `<div class="lowrow"><span>${esc(i.name)} <span class="small muted">เหลือ ${fmt(st[i.id])} ${esc(i.usage_unit)}</span></span><span class="pill ${c}">${l}</span></div>`}).join(''):'<p class="muted">วัตถุดิบทุกตัวอยู่ในระดับปกติ</p>';
}

/* ---------- other tabs ---------- */
const lc=s=>String(s??'').toLowerCase();
function fillSelect(sel,values,allLabel){const el=$(sel);if(!el)return;const cur=el.value;const want=[''].concat(values);if(el.options.length===want.length&&[...el.options].every((o,i)=>o.value===want[i]))return;
  el.innerHTML=`<option value="">${allLabel}</option>`+values.map(v=>`<option>${esc(v)}</option>`).join('');el.value=want.includes(cur)?cur:''}
function renderStock(st,ings){
  const cats=[...new Set(ings.map(i=>i.category).filter(Boolean))].sort();fillSelect('#sCat',cats,'ทุกหมวด');
  const q=lc($('#sQ').value.trim()),cat=$('#sCat').value,sst=$('#sSt').value,inact=$('#sInact').checked;
  const active=ings.filter(i=>yes(i.active));const val=active.reduce((a,i)=>a+Math.max(0,st[i.id]??0)*cpu(i),0);
  const nLow=active.filter(i=>stockState(i,st[i.id]??0)[1]==='p-warn').length,nOut=active.filter(i=>stockState(i,st[i.id]??0)[1]==='p-bad').length;
  $('#sKpi').innerHTML=`<div class="kpi"><span>มูลค่าสต๊อกคงเหลือรวม</span><b>${baht(val)}</b></div><div class="kpi"><span>วัตถุดิบที่ใช้งาน</span><b>${active.length} รายการ</b></div><div class="kpi${nLow?' warn':''}"><span>ใกล้หมด</span><b>${nLow} รายการ</b></div><div class="kpi${nOut?' hot':''}"><span>หมด</span><b>${nOut} รายการ</b></div>`;
  const rows=ings.filter(i=>(inact||yes(i.active))&&(!cat||i.category===cat)&&(!sst||stockState(i,st[i.id]??0)[1]===sst)&&(!q||lc([i.id,i.name,i.category,i.supplier].join(' ')).includes(q)));
  $('#aIng').innerHTML=rows.length?`<p class="tcount">${rows.length} จาก ${ings.length} รายการ</p><div class="tscroll"><table><thead><tr><th>วัตถุดิบ</th><th class="num">คงเหลือ</th><th class="num">ต้นทุน/หน่วย</th><th class="num">มูลค่าคงเหลือ</th><th class="num">ขั้นต่ำ / เต็ม</th><th>สถานะ</th><th><span class="vh">จัดการ</span></th></tr></thead><tbody>${rows.map(i=>{const c=st[i.id]??0;const[l,cl]=stockState(i,c);return `<tr${yes(i.active)?'':' class="inactive"'}><td><b>${esc(i.name)}</b><div class="small muted">${esc(i.id)}${i.category?' · '+esc(i.category):''}${i.supplier?' · '+esc(i.supplier):''}${yes(i.active)?'':' · ปิดใช้งาน'}</div></td><td class="num"><b>${fmt(c)}</b> ${esc(i.usage_unit)}</td><td class="num">${baht(cpu(i))}<span class="small muted">/${esc(i.usage_unit)}</span></td><td class="num">${baht(Math.max(0,c)*cpu(i))}</td><td class="num">${fmt(i.min_stock)} / ${fmt(i.par_stock)}</td><td><span class="pill ${cl}">${l}</span></td><td><div class="acts"><button class="pri sm" data-mv="EDIT" data-i="${esc(i.id)}">แก้ไขคงเหลือ/มูลค่า</button><button class="sm" data-mv="IN" data-i="${esc(i.id)}">รับเข้า</button><button class="sm" data-mv="WASTE" data-i="${esc(i.id)}">ของเสีย</button><button class="sm ghost" data-edit="ingredients" data-id="${esc(i.id)}">ข้อมูลวัตถุดิบ</button></div></td></tr>`}).join('')}</tbody></table></div>`:emptyFilter();
  const mq=lc($('#mQ').value.trim()),mt=$('#mType').value,mf=$('#mFrom').value,mto=$('#mTo').value;
  const mv=[];Object.values(S.movements).forEach(m=>{if(mt&&m.type!==mt)return;const d=dstr(m.created_at);if(mf&&d<mf||mto&&d>mto)return;(m.lines||[]).forEach(l=>{if(mq&&!lc(iname(l.ingredient_id)+' '+(m.ref_id||'')+' '+(m.note||'')).includes(mq))return;mv.push({...l,t:m.created_at,type:m.type,ref:m.ref_id,note:m.note})})});mv.sort((a,b)=>b.t-a.t);
  $('#aMv').innerHTML=mv.length?`<p class="tcount">${mv.length} รายการ${mv.length>300?' (แสดง 300 รายการล่าสุด)':''}</p><div class="tscroll"><table><thead><tr><th>วันเวลา</th><th>ประเภท</th><th>วัตถุดิบ</th><th class="num">จำนวน</th><th class="num">มูลค่า</th><th>อ้างอิง</th><th>หมายเหตุ</th></tr></thead><tbody>${mv.slice(0,300).map(r=>`<tr><td class="nowrap">${dstr(r.t)} ${tstr(r.t)}</td><td><span class="pill ${r.qty_change<0?'p-bad':'p-ok'}">${esc(MV_TH[r.type]||r.type)}</span></td><td>${esc(iname(r.ingredient_id))}</td><td class="num">${r.qty_change>0?'+':''}${fmt(r.qty_change)} ${esc(S.ingredients[r.ingredient_id]?.usage_unit||'')}</td><td class="num">${baht(r.qty_change*r.unit_cost)}</td><td>${esc(r.ref||'')}</td><td class="small">${esc(r.note||'')}</td></tr>`).join('')}</tbody></table></div>`:emptyFilter('ไม่มีการเคลื่อนไหวสต๊อกตามเงื่อนไขนี้');
}
const emptyFilter=(t='ไม่พบรายการตามตัวกรองนี้')=>`<div class="empty"><p><b>${t}</b></p><p class="small muted">ลองล้างคำค้นหา หรือเปลี่ยนตัวกรอง/ช่วงวันที่</p></div>`;
function renderMenu(){
  const q=lc($('#nQ').value.trim()),stF=$('#nSt').value;const okRow=(x,txt)=>(!stF||(stF==='Y')===yes(x.active))&&(!q||lc(txt).includes(q));
  const sp0=list('spices').find(s=>+s.level===0)?.id||list('spices')[0]?.id;
  const recBtn=k=>`<button type="button" class="sm ghost" data-rec="${esc(k)}" aria-expanded="${openRec.has(k)}">${openRec.has(k)?'ซ่อนสูตร':'ดูสูตร'}</button>`;
  const recBox=(x,kind)=>`<div class="recgrid">${list('sizes').map(z=>{const r=recipeFor(x,kind,z);const c=r.rows.reduce((a,q)=>a+q.qty*cpu(S.ingredients[q.ingredient_id]),0);return `<div class="recbox"><h4>${esc(z.name_th)} <span class="small muted">ต้นทุนส่วนนี้ ${baht(c)}</span></h4>${r.rows.length?`<ul>${r.rows.map(q=>`<li><span>${esc(iname(q.ingredient_id))}</span><b>${fmt(q.qty,3)} ${esc(S.ingredients[q.ingredient_id]?.usage_unit||'')}</b></li>`).join('')}</ul>`:'<p class="small muted">ยังไม่มีสูตร</p>'}${r.calc?'<p class="small muted">คำนวณจากตัวคูณ</p>':''}</div>`}).join('')}</div>`;
  const mPills=m=>{const f=(m.fillings||[])[0];if(!f)return '<span class="pill p-bad">ยังไม่ได้เลือกไส้</span>';return list('sizes').filter(z=>yes(z.active)).map(z=>{const it={menu_id:m.id,filling_id:f,size_id:z.id,spice_id:sp0};const p=price(it),c=cost(it),g=p-c;return `<span class="pill ${g<0?'p-bad':(p>0&&g/p<.3)?'p-warn':'p-ok'}" title="ราคา ${baht(p)} ต้นทุน ${baht(c)}">${esc(z.name_th)} ${baht(g)}</span>`}).join(' ')};
  const thumb=m=>{const u=Object.values(m.images||{}).find(imgOK);return u?`<img class="mthumb" src="${esc(u)}" alt="" width="44" height="44" loading="lazy">`:'<span class="mthumb ph" aria-hidden="true"></span>'};
  const ms=list('menus').filter(m=>okRow(m,[m.name_th,m.description,...(m.fillings||[]).map(f=>S.fillings[f]?.name_th)].join(' ')));
  $('#aMenus').innerHTML=ms.length?`<div class="tscroll"><table class="mtab"><thead><tr><th>เมนู</th><th class="num">ราคาฐาน</th><th>กำไร/ชิ้น (ตามขนาด)</th><th>สถานะ</th><th><span class="vh">จัดการ</span></th></tr></thead><tbody>${ms.map(m=>{const k='menus:'+m.id;return `<tr><td><div class="mcell">${thumb(m)}<div><b>${esc(m.name_th)}</b><div class="small muted">${(m.fillings||[]).map(f=>esc(S.fillings[f]?.name_th||f)).join(', ')||'ยังไม่ได้เลือกไส้'} · ${m.spicy_allowed==='N'?'ไม่มีระดับเผ็ด':'มีระดับเผ็ด'}${+m.extra_cost?' · ต้นทุนอื่น '+baht(m.extra_cost):''}</div></div></div></td><td class="num">${baht(m.base_price)}</td><td class="small">${mPills(m)}</td><td>${yn(m.active)}</td><td><div class="acts">${recBtn(k)}<button class="sm" data-edit="menus" data-id="${esc(m.id)}">แก้ไข</button></div></td></tr>${openRec.has(k)?`<tr class="recrow"><td colspan="5">${recBox(m,'menus')}</td></tr>`:''}`}).join('')}</tbody></table></div>`:emptyFilter();
  const fs=list('fillings').filter(f=>okRow(f,f.name_th));
  $('#aFill').innerHTML=fs.length?`<div class="tscroll"><table class="mtab"><thead><tr><th>ไส้</th><th class="num">ราคาบวก</th><th>ปรับเผ็ด</th><th>สถานะ</th><th><span class="vh">จัดการ</span></th></tr></thead><tbody>${fs.map(f=>{const k='fillings:'+f.id;return `<tr><td><b>${esc(f.name_th)}</b></td><td class="num">${+f.add_price?baht(f.add_price):'–'}</td><td class="small">${yes(f.spicy_allowed)?'ได้':'ไม่ได้'}</td><td>${yn(f.active)}</td><td><div class="acts">${recBtn(k)}<button class="sm" data-edit="fillings" data-id="${esc(f.id)}">แก้ไข</button></div></td></tr>${openRec.has(k)?`<tr class="recrow"><td colspan="5">${recBox(f,'fillings')}</td></tr>`:''}`}).join('')}</tbody></table></div>`:emptyFilter();
  const zs=list('sizes').filter(z=>okRow(z,z.name_th+' '+(z.description||'')));
  $('#aSizes').innerHTML=zs.length?`<div class="tscroll"><table class="mtab"><thead><tr><th>ขนาด</th><th class="num">ราคาบวก</th><th class="num">ต้นทุนอื่น/ชิ้น</th><th>สถานะ</th><th><span class="vh">จัดการ</span></th></tr></thead><tbody>${zs.map(z=>`<tr><td><b>${esc(z.name_th)}</b><div class="small muted">${esc(z.description||'')}</div></td><td class="num">${+z.add_price?baht(z.add_price):'–'}</td><td class="num">${+z.extra_cost?baht(z.extra_cost):'–'}</td><td>${yn(z.active)}</td><td><div class="acts"><button class="sm" data-edit="sizes" data-id="${esc(z.id)}">แก้ไข</button></div></td></tr>`).join('')}</tbody></table></div>`:emptyFilter();
  const ss=list('spices').filter(s=>okRow(s,s.name_th));
  $('#aSpice').innerHTML=ss.length?`<div class="tscroll"><table class="mtab"><thead><tr><th>ระดับ</th><th class="num">ราคาบวก</th><th>สถานะ</th><th><span class="vh">จัดการ</span></th></tr></thead><tbody>${ss.map(s=>{const k='spices:'+s.id;return `<tr><td><b>${esc(s.name_th)}</b></td><td class="num">${+s.add_price?baht(s.add_price):'–'}</td><td>${yn(s.active)}</td><td><div class="acts">${(s.recipe||[]).length?recBtn(k):''}<button class="sm" data-edit="spices" data-id="${esc(s.id)}">แก้ไข</button></div></td></tr>${openRec.has(k)?`<tr class="recrow"><td colspan="4"><div class="recbox small">${recipeTxt(s.recipe)}</div></td></tr>`:''}`}).join('')}</tbody></table></div>`:emptyFilter();
}
function renderCost(){
  const zsAll=list('sizes');fillSelect('#cSize',zsAll.map(z=>z.name_th),'ทุกขนาด');
  const xc=$('#aXc');if(xc&&!xc.dataset.ready){xc.dataset.ready='1';
    xc.innerHTML=`<fieldset><legend>ตามขนาด (บรรจุภัณฑ์ของแต่ละแบบ)</legend>${zsAll.map(z=>`<label>${esc(z.name_th)} (บาท/ชิ้น)<input type="number" min="0" step="0.01" inputmode="decimal" data-xc="sizes:${esc(z.id)}" value="${esc(+z.extra_cost||0)}"></label>`).join('')}</fieldset><fieldset><legend>ตามเมนู (เช่น ซอส ฉลาก)</legend>${list('menus').map(m=>`<label>${esc(m.name_th)} (บาท/ชิ้น)<input type="number" min="0" step="0.01" inputmode="decimal" data-xc="menus:${esc(m.id)}" value="${esc(+m.extra_cost||0)}"></label>`).join('')}</fieldset>`}
  const q=lc($('#cQ').value.trim()),zf=$('#cSize').value,onlyAct=$('#cAct').checked,sort=$('#cSort').value;
  const sp0=list('spices').find(s=>+s.level===0)?.id||list('spices')[0]?.id;const rows=[];
  list('menus').forEach(m=>{if(onlyAct&&!yes(m.active))return;(m.fillings||[]).forEach(f=>{const fl=S.fillings[f];if(onlyAct&&fl&&!yes(fl.active))return;zsAll.forEach(z=>{if(onlyAct&&!yes(z.active))return;if(zf&&z.name_th!==zf)return;
    const it={menu_id:m.id,filling_id:f,size_id:z.id,spice_id:sp0};const name=m.name_th+((m.fillings||[]).length>1?' · '+(fl?.name_th||f):'');if(q&&!lc(name).includes(q))return;
    const p=price(it),ic=R.ingredientCost(ctx(),it),ec=R.extraCost(ctx(),it),c=ic+ec;rows.push({name,size:z.name_th,p,ic,ec,c,g:p-c,pct:p>0?(p-c)/p*100:0})})})});
  rows.sort(sort==='gp_asc'?(a,b)=>a.g-b.g:sort==='pct_asc'?(a,b)=>a.pct-b.pct:sort==='name'?(a,b)=>a.name.localeCompare(b.name,'th')||a.size.localeCompare(b.size,'th'):(a,b)=>b.g-a.g);
  $('#aCost').innerHTML=rows.length?`<p class="tcount">${rows.length} รายการ · ราคาและต้นทุนคิดที่ระดับไม่เผ็ด (ระดับเผ็ดที่มีราคาบวก/สูตรเพิ่มจะคิดตามจริงตอนขาย)</p><div class="tscroll"><table><thead><tr><th>สินค้า</th><th>ขนาด</th><th class="num">ราคาขาย</th><th class="num">ต้นทุนวัตถุดิบ</th><th class="num">ต้นทุนอื่น</th><th class="num">ต้นทุนรวม/ชิ้น</th><th class="num">กำไร/ชิ้น</th><th class="num">% กำไร</th></tr></thead><tbody>${rows.map(r=>`<tr><td><b>${esc(r.name)}</b></td><td>${esc(r.size)}</td><td class="num">${baht(r.p)}</td><td class="num">${baht(r.ic)}</td><td class="num">${r.ec?baht(r.ec):'–'}</td><td class="num"><b>${baht(r.c)}</b></td><td class="num">${baht(r.g)}</td><td class="num"><span class="pill ${r.g<0?'p-bad':(r.p>0&&r.pct<30)?'p-warn':'p-ok'}">${r.p>0?fmt(r.pct,1)+'%':'–'}</span></td></tr>`).join('')}</tbody></table></div>`:emptyFilter();
}
async function saveExtraCosts(b){const err=$('#xcErr');err.textContent='';const ch=[];
  for(const el of document.querySelectorAll('#aXc [data-xc]')){const[col,id]=el.dataset.xc.split(':');const v=el.value===''?0:+el.value;if(!(v>=0)){err.textContent='ต้นทุนอื่นต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป';el.focus();return}if(r2(+(S[col][id]?.extra_cost)||0)!==r2(v))ch.push([col,id,r2(v)])}
  if(!ch.length){toast('ไม่มีการเปลี่ยนแปลง');return}b.disabled=true;
  try{for(const[col,id,v] of ch)await db.doc(col+'/'+id).update({extra_cost:v});toast('บันทึกต้นทุนอื่นแล้ว '+ch.length+' รายการ');const x=$('#aXc');if(x)delete x.dataset.ready}catch(e){err.textContent='บันทึกไม่สำเร็จ: '+(e?.message||e)}finally{b.disabled=false}}
let privAll=0;
async function loadAllPriv(force){if(!db||(!force&&Date.now()-privAll<60e3))return;privAll=Date.now();try{const q=await db.collection('order_private').get();q.docs.forEach(d=>{priv[d.id]=d.data()})}catch(e){}}
function filteredOrders(){const f=$('#oFrom').value,t=$('#oTo').value,s=$('#oSt').value,pay=$('#oPay').value,qq=lc(($('#oQ')?.value||'').trim());
  let os=list('orders').filter(o=>{const d=dstr(o.created_at);return (!f||d>=f)&&(!t||d<=t)&&(!s||o.status===s)&&(!pay||o.payment_status===pay)}).sort((a,b)=>b.created_at-a.created_at);
  if(qq){os.forEach(needPriv);os=os.filter(o=>lc([o.id,pv(o).customer_name,pv(o).phone,pv(o).address,...(o.items||[]).map(i=>i.label)].join(' ')).includes(qq))}return os}
function renderOrders(){
  const os=filteredOrders();os.slice(0,60).forEach(needPriv);
  const ok=os.filter(o=>o.status!=='cancelled');$('#oSum').innerHTML=`<div class="kpi"><span>ออเดอร์ตามตัวกรอง</span><b>${os.length}</b></div><div class="kpi"><span>ยอดรวม (ไม่นับยกเลิก)</span><b>${baht(sumBy(ok,o=>o.total))}</b></div><div class="kpi"><span>กำไรขั้นต้น (ไม่นับยกเลิก)</span><b>${baht(sumBy(ok,gpOf))}</b></div>`;
  const fld=(lab,val,extra='')=>`<div class="hf"><span class="hl">${lab}</span><span class="hv${extra}">${val}</span></div>`;
  $('#aOrders').innerHTML=os.length?os.slice(0,100).map(o=>{const p=pv(o),loaded=o.id in priv;const ph=String(p.phone||'');
    return `<div class="hcard">
     <div class="hcol"><div class="hid">${esc(o.id)}</div><div class="small muted">${dstr(o.created_at)} · ${tstr(o.created_at)} น.</div>
      <div style="margin-top:6px"><span class="pill ${o.status==='cancelled'?'p-bad':o.status==='completed'?'p-ok':'p-warn'}">${esc(ST_TH[o.status]||o.status)}</span>${o.cancelled_by==='customer'?'<div class="small muted">ลูกค้ายกเลิกเอง</div>':''}</div></div>
     <div class="hcol"><div class="htitle">ลูกค้า</div>${!loaded?'<div class="small muted">กำลังโหลด…</div>':
       fld('ชื่อ',esc(p.customer_name||'-'))+fld('เบอร์โทร',ph?`<a href="tel:${esc(ph.replace(/[^0-9+]/g,''))}">${esc(ph)}</a>`:'-')+fld('ที่อยู่',esc(p.address||'ไม่ได้ระบุ'),p.address?'':' muted')+(p.note?fld('หมายเหตุ',esc(p.note)):'')}</div>
     <div class="hcol"><div class="htitle">รายการ</div><div class="small">${(o.items||[]).map(i=>esc(i.label)+' × '+esc(i.qty)).join('<br>')}</div>${+o.delivery_fee?`<div class="small muted">ค่าส่ง ${baht(o.delivery_fee)}</div>`:''}</div>
     <div class="hcol"><div class="htitle">ยอดเงิน</div>${fld('ยอดรวม','<b>'+baht(o.total)+'</b>')}${fld('ต้นทุน',baht(o.cost))}${fld('กำไร',baht(gpOf(o)))}
      <div style="margin-top:6px"><span class="pill ${PAY_CL[o.payment_status]||'p-warn'}">${esc(PAY_TH[o.payment_status]||o.payment_status)}</span></div>
      <div class="acts" style="margin-top:6px">${slipHtml(o,true)}${chatBtn(o,'shop')}${o.payment_status==='claimed'?`<button data-paid="${esc(o.id)}">ตรวจยอดแล้ว</button>`:''}</div></div>
    </div>`}).join('')+(os.length>100?`<p class="tcount">แสดง 100 จาก ${os.length} ออเดอร์ ใช้ตัวกรองเพื่อหาออเดอร์ที่ต้องการ หรือส่งออก CSV เพื่อดูทั้งหมด</p>`:''):emptyFilter('ไม่มีออเดอร์ตามเงื่อนไขนี้');
}
async function exportCsv(b){b.disabled=true;b.textContent='กำลังเตรียมไฟล์…';try{await loadAllPriv(true);const os=filteredOrders();
  const q=v=>'"'+String(v??'').replace(/"/g,'""')+'"';const head=['เลขออเดอร์','วันที่','เวลา','สถานะ','การชำระเงิน','ชื่อลูกค้า','เบอร์โทร','ที่อยู่/หมายเหตุ','รายการ','ยอดสินค้า','ค่าส่ง','ยอดรวม','ต้นทุน','กำไรขั้นต้น'];
  const lines=[head.map(q).join(',')].concat(os.map(o=>{const p=pv(o);return [o.id,dstr(o.created_at),tstr(o.created_at),ST_TH[o.status]||o.status,PAY_TH[o.payment_status]||o.payment_status,p.customer_name,p.phone,[p.address,p.note].filter(Boolean).join(' / '),(o.items||[]).map(i=>i.label+' x '+i.qty).join('; '),o.subtotal,o.delivery_fee||0,o.total,o.cost,r2(gpOf(o))].map(q).join(',')}));
  const blob=new Blob(['\ufeff'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='gohango-orders-'+($('#oFrom').value||'all')+'_'+($('#oTo').value||'all')+'.csv';document.body.appendChild(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},500);toast('ส่งออก '+os.length+' ออเดอร์แล้ว')}
  catch(e){toast('ส่งออกไม่สำเร็จ')}finally{b.disabled=false;b.textContent='ส่งออกไฟล์ CSV'}}
function renderMoney(st,ings){
  let f=$('#pFrom').value||'0000',t=$('#pTo').value||'9999';if(f>t)[f,t]=[t,f];const os=salesIn(f,t);
  const pcs=sumBy(os,pcsOf);const sales=sumBy(os,o=>o.subtotal),cogs=sumBy(os,o=>o.cost),gp=sales-cogs;
  let waste=0,shortV=0;Object.values(S.movements).forEach(m=>{if(dstr(m.created_at)<f||dstr(m.created_at)>t)return;(m.lines||[]).forEach(l=>{const v=-(+l.qty_change||0)*(+l.unit_cost||0);if(m.type==='WASTE')waste+=v;if(m.type==='ADJUST')shortV+=v})});
  const exAll=list('expenses').filter(e=>e.date>=f&&e.date<=t);const exp=sumBy(exAll,e=>e.amount);
  const dinc=sumBy(os,o=>o.delivery_fee);const net=gp+dinc-waste-shortV-exp,avg=pcs?gp/pcs:0;const be=net<0&&avg>0?Math.ceil(-net/avg):0;
  const stockVal=ings.reduce((a,i)=>a+Math.max(0,st[i.id]??0)*cpu(i),0);
  const Rw=[['จำนวนออเดอร์ที่จัดส่งแล้ว',os.length+' ออเดอร์'],['จำนวนชิ้นที่ขาย',pcs+' ชิ้น'],['ยอดขาย',baht(sales)],['ต้นทุนสินค้าที่ขาย (วัตถุดิบ + ต้นทุนอื่น)',baht(cogs)],['กำไรขั้นต้น',baht(gp)],['% กำไรขั้นต้น',sales?fmt(gp/sales*100,1)+'%':'–'],['รายได้ค่าส่ง',baht(dinc)],['ของเสีย/ทิ้ง',baht(waste)],['ปรับยอดสต๊อก (ขาด/เกินจากการแก้ไขคงเหลือ)',baht(shortV)],['ค่าใช้จ่ายร้าน',baht(exp)]];
  $('#aPnl').innerHTML=`<table class="pnl"><tbody>${Rw.map(([a,b])=>`<tr><td>${a}</td><td>${b}</td></tr>`).join('')}<tr class="sum"><td>กำไร (ขาดทุน) สุทธิ</td><td class="${net<0?'neg':'pos'}">${baht(net)}</td></tr><tr><td>ผลลัพธ์</td><td><span class="pill ${net<0?'p-bad':'p-ok'}">${net<0?'ขาดทุน':'กำไร'}</span></td></tr><tr><td>กำไรขั้นต้นเฉลี่ยต่อชิ้น</td><td>${baht(avg)}</td></tr><tr><td>ต้องขายอีกกี่ชิ้นถึงคุ้มทุน</td><td>${net<0?(avg>0?fmt(be,0)+' ชิ้น':'ยังคำนวณไม่ได้ (ยังไม่มียอดขาย)'):'คุ้มทุนแล้ว'}</td></tr><tr><td>มูลค่าสต๊อกคงเหลือทั้งหมด (ตอนนี้)</td><td>${baht(stockVal)}</td></tr></tbody></table><p class="small muted">นับเฉพาะออเดอร์สถานะ "จัดส่งแล้ว" ในช่วงวันที่เลือก</p>`;
  const eq=lc($('#eQ').value.trim()),et=$('#eType').value;const ex=exAll.filter(e=>(!et||e.type===et)&&(!eq||lc(e.category+' '+(e.description||'')).includes(eq))).sort((a,b)=>String(b.date).localeCompare(a.date));
  $('#aEx').innerHTML=ex.length?`<p class="tcount">${ex.length} รายการ · รวม ${baht(sumBy(ex,e=>e.amount))}</p><div class="tscroll"><table><thead><tr><th>วันที่</th><th>หมวด</th><th>รายละเอียด</th><th>ประเภท</th><th class="num">จำนวนเงิน</th><th><span class="vh">จัดการ</span></th></tr></thead><tbody>${ex.map(e=>`<tr><td class="nowrap">${esc(e.date)}</td><td>${esc(e.category)}</td><td>${esc(e.description||'')}</td><td>${esc(e.type||'')}</td><td class="num">${baht(e.amount)}</td><td><button class="sm ${armed==='ex'+e.id?'danger':''}" data-delex="${esc(e.id)}">${armed==='ex'+e.id?'ยืนยันลบ':'ลบ'}</button></td></tr>`).join('')}</tbody></table></div>`:emptyFilter('ยังไม่มีค่าใช้จ่ายตามเงื่อนไขนี้');
}
function renderSettings(){const cz=$('#clearZone');if(cz)cz.hidden=window.GH_AUTH?.role?.()!=='admin';
  const s=set();
  $('#aBrand').innerHTML=`<div class="brandprev"><span class="bp-logo">${logoOK(s.logo_url)?`<img src="${esc(s.logo_url)}" alt="โลโก้ร้านปัจจุบัน" width="64" height="64">`:DEFAULT_LOGO}</span><div><div class="small muted">ชื่อร้าน</div><b>${esc(s.shop_name||'GOHANGO')}</b><div class="small muted" style="margin-top:6px">หัวข้อหน้าร้าน</div><div>${esc(shopTitle(s))}</div><div class="small muted" style="margin-top:6px">คำโปรย (Quote)</div><div>${shopTagline(s)?esc(shopTagline(s)):'<span class="muted">ไม่แสดง</span>'}</div></div></div>`;
  const cs=contactLinks(s);$('#aContact').innerHTML=cs.length?`<ul class="clist">${cs.map(c=>`<li><span class="small muted">${c.label}</span><a href="${esc(c.href)}" target="_blank" rel="noopener">${esc(c.text)}</a></li>`).join('')}</ul>${s.contact_note?`<p class="small muted">${esc(s.contact_note)}</p>`:''}`:'<p class="muted">ยังไม่ได้ตั้งช่องทางติดต่อ ลูกค้าจะติดต่อได้ทางแชทในหน้าออเดอร์เท่านั้น</p>';
  const rows=[['ชื่อร้าน',s.shop_name],['ข้อความเสียงเมื่อมีออเดอร์ใหม่',s.alert_text||'รับลูกค้าเร็ว'],['ข้อความเสียงเมื่อลูกค้าทักแชท',s.chat_alert_text||'ลูกค้าทักแชทมา'],['รูปแบบ QR ชำระเงิน',s.pay_mode==='generated'?'สร้าง QR พร้อมยอดเงินอัตโนมัติ':'ใช้รูปโปสเตอร์ QR ของร้าน'],['เลขพร้อมเพย์รับเงิน',s.promptpay_id||'ยังไม่ได้ตั้ง'],['ชื่อบัญชีที่แสดงใต้ QR',s.promptpay_name||'-'],['เวลารอเมื่อไม่มีคิว',`${s.base_wait_min}–${s.base_wait_max} นาที`],['เวลาเพิ่มต่อ 1 คิว',s.per_queue_minutes+' นาที'],['ค่าส่ง',+s.delivery_fee_flat?baht(s.delivery_fee_flat):'ฟรี'],['สั่งได้สูงสุดต่อรายการ',(s.max_qty_per_item||20)+' ชิ้น'],['ยกเลิกแล้วคืนวัตถุดิบ',yes(s.restore_stock_on_cancel)?'ใช่':'ไม่'],['วัตถุดิบไม่พอไม่ให้สั่ง',yes(s.block_order_if_insufficient)?'ใช่':'ไม่']];
  renderHours();
  $('#aSet').innerHTML=`<div class="tscroll"><table class="kv"><tbody>${rows.map(([a,b])=>`<tr><th scope="row">${a}</th><td>${esc(b)}</td></tr>`).join('')}</tbody></table></div>`;
}
function refreshBack(){
  if(!$('#adminBody').firstChild)return openSub(sub);
  if(sub==='kitchen')return renderKitchen();
  const st=stockMap();const ings=list('ingredients');
  if(sub==='dash')renderDash(st,ings);
  else if(sub==='stock')renderStock(st,ings);
  else if(sub==='menu')renderMenu();
  else if(sub==='cost')renderCost();
  else if(sub==='orders')renderOrders();
  else if(sub==='money')renderMoney(st,ings);
  else if(sub==='settings')renderSettings();
}

/* ---------- brand (logo, title, quote) & contact channels ---------- */
const DEFAULT_LOGO=`<svg width="34" height="34" viewBox="0 0 100 100" aria-hidden="true"><path d="M50 8C62 8 92 70 92 80c0 8-6 12-14 12H22c-8 0-14-4-14-12C8 70 38 8 50 8z" fill="#fff"/><ellipse cx="41" cy="50" rx="4" ry="5" fill="#2b1a1d"/><ellipse cx="59" cy="50" rx="4" ry="5" fill="#2b1a1d"/><ellipse cx="32" cy="60" rx="6" ry="3.5" fill="#ff9fb0"/><ellipse cx="68" cy="60" rx="6" ry="3.5" fill="#ff9fb0"/><rect x="30" y="66" width="40" height="26" rx="4" fill="#1c1b1b"/></svg>`;
const logoOK=p=>imgOK(p)||(typeof p==='string'&&p.length<200000&&/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(p));
const shopTitle=s=>(s.shop_title||'').trim()||((s.shop_name||'GOHANGO')+' ข้าวปั้นญี่ปุ่นสไตล์ไทย');
const shopTagline=s=>'tagline' in s?String(s.tagline||'').trim():'หิวระหว่างคาบ? สั่งเลย ส่งถึงหอ ส่งถึงตึกเรียน';
let brandKey='';
function applyBrand(){const s=set();const key=[s.logo_url||'',s.shop_name||''].join('|');if(key===brandKey)return;brandKey=key;
  document.querySelectorAll('.brandmark').forEach(el=>{el.innerHTML=logoOK(s.logo_url)?`<img class="brandlogo" src="${esc(s.logo_url)}" alt="" width="34" height="34">`:DEFAULT_LOGO});
  document.querySelectorAll('.brandname').forEach(el=>{el.textContent=s.shop_name||'GOHANGO'})}
const safeUrl=u=>{u=String(u||'').trim();if(!u)return '';if(!/^https?:\/\//i.test(u))u='https://'+u;try{const x=new URL(u);return /^https?:$/.test(x.protocol)?x.href:''}catch(e){return ''}};
function contactLinks(s){const out=[];
  const ph=String(s.contact_phone||'').replace(/[^0-9+]/g,'');if(ph.length>=9)out.push({k:'phone',label:'โทร',href:'tel:'+ph,text:s.contact_phone});
  const ln=String(s.contact_line||'').trim();if(ln){const href=/^https?:\/\//i.test(ln)||/line\.me/i.test(ln)?safeUrl(ln):'https://line.me/R/ti/p/'+encodeURIComponent(ln.startsWith('@')?ln:'~'+ln);if(href)out.push({k:'line',label:'LINE',href,text:ln})}
  const fb=safeUrl(s.contact_facebook);if(fb)out.push({k:'fb',label:'Facebook',href:fb,text:String(s.contact_facebook).replace(/^https?:\/\/(www\.)?/i,'')});
  const ig=String(s.contact_instagram||'').trim();if(ig){const href=/^https?:\/\/|instagram\.com/i.test(ig)?safeUrl(ig):'https://instagram.com/'+encodeURIComponent(ig.replace(/^@/,''));if(href)out.push({k:'ig',label:'Instagram',href,text:ig.startsWith('@')||/instagram/i.test(ig)?ig.replace(/^https?:\/\/(www\.)?/i,''):'@'+ig})}
  const em=String(s.contact_email||'').trim();if(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em))out.push({k:'mail',label:'อีเมล',href:'mailto:'+em,text:em});
  return out}
function renderContact(){const s=set(),cs=contactLinks(s);const b=$('#contactBtn');if(b)b.hidden=!cs.length;
  const html=cs.map(c=>`<a class="cchip" href="${esc(c.href)}" target="_blank" rel="noopener"><span class="small">${c.label}</span> ${esc(c.text)}</a>`).join('');
  const ft=$('#contactFoot');if(ft)ft.innerHTML=cs.length?`<div class="cfoot"><b>ติดต่อร้าน</b> ${html}${s.contact_note?`<div class="small muted">${esc(s.contact_note)}</div>`:''}</div>`:'';
  const dl=$('#contactList');if(dl)dl.innerHTML=cs.length?`<div class="clinks">${cs.map(c=>`<a class="cbig" href="${esc(c.href)}" target="_blank" rel="noopener"><span>${c.label}</span><b>${esc(c.text)}</b></a>`).join('')}</div>${s.contact_note?`<p class="small muted">${esc(s.contact_note)}</p>`:''}<p class="small muted">มีคำถามเกี่ยวกับออเดอร์ ทักแชทจากหน้าออเดอร์ได้เลย ร้านจะเห็นเลขออเดอร์ของคุณทันที</p>`:'<p>ตอนนี้ติดต่อร้านได้ทางแชทในหน้าออเดอร์</p>'}
let logoDraft=null;
async function compressLogo(file){const url=URL.createObjectURL(file);try{const img=await new Promise((res,rej)=>{const i=new Image();i.onload=()=>res(i);i.onerror=rej;i.src=url});
  for(const mx of [256,200,160,128]){const k=Math.min(1,mx/Math.max(img.naturalWidth,img.naturalHeight));const c=document.createElement('canvas');c.width=Math.max(1,Math.round(img.naturalWidth*k));c.height=Math.max(1,Math.round(img.naturalHeight*k));c.getContext('2d').drawImage(img,0,0,c.width,c.height);const d=c.toDataURL('image/png');if(d.length<190000)return d}
  throw new Error('big')}finally{URL.revokeObjectURL(url)}}
const logoPrev=()=>{const el=$('#logoPrev');if(el)el.innerHTML=logoOK(logoDraft)?`<img src="${esc(logoDraft)}" alt="ตัวอย่างโลโก้ใหม่" width="72" height="72">`:`<span class="lp-def">${DEFAULT_LOGO}</span><span class="small muted">ใช้โลโก้ข้าวปั้นตั้งต้น</span>`};
function openBrand(){const s=set();logoDraft=logoOK(s.logo_url)?s.logo_url:null;
  dialog(`<h2>แก้ไขแบรนด์ร้าน</h2><fieldset class="fs"><legend>โลโก้</legend><div class="logoedit"><div id="logoPrev" class="logoprev"></div><div class="acts"><label class="btnlike"><input class="vh" type="file" accept="image/*" id="logoFile">เลือกรูปโลโก้</label><button type="button" id="logoDel">ใช้โลโก้ตั้งต้น</button></div></div><p class="small muted">แนะนำรูปสี่เหลี่ยมจัตุรัสพื้นใส (PNG) ระบบย่อรูปให้อัตโนมัติ</p></fieldset>
   <div class="fgrid"><label>ชื่อร้าน (แสดงบนแถบด้านบน)<input data-s="shop_name" maxlength="40" value="${esc(s.shop_name||'GOHANGO')}" required></label><label>หัวข้อหน้าร้าน<input data-s="shop_title" maxlength="80" value="${esc(shopTitle(s))}"></label></div>
   <label>คำโปรย (Quote) ใต้หัวข้อ<input data-s="tagline" maxlength="120" value="${esc(shopTagline(s))}"><span class="help">เว้นว่างถ้าไม่ต้องการแสดงคำโปรย</span></label>`,async()=>{
    const p={};document.querySelectorAll('#dlgForm [data-s]').forEach(el=>p[el.dataset.s]=el.value.trim());if(!p.shop_name)throw new Error('กรุณากรอกชื่อร้าน');
    const old=set().logo_url||'';let url=logoDraft||'';
    if(url.startsWith('data:')&&window.GH_BACKEND?.uploadBrandImage){try{url=await GH_BACKEND.uploadBrandImage(url)}catch(x){throw new Error('อัปโหลดโลโก้ไม่สำเร็จ: '+(x?.message||x))}}
    p.logo_url=url;await saveSettings(p);if(old&&old!==url&&window.GH_BACKEND?.removeMenuImages)GH_BACKEND.removeMenuImages([old]).catch(()=>{});brandKey='';toast('บันทึกแบรนด์ร้านแล้ว')});logoPrev()}
function openClearOrders(){const n=(S.orders||[]).length;
  dialog(`<h2>ล้างประวัติออเดอร์</h2>
   <div class="warnbox" style="padding:10px 12px"><b>ลบถาวร กู้คืนไม่ได้</b> — ออเดอร์ทั้งหมด${n?` (${fmt(n,0)} ออเดอร์)`:''} พร้อมชื่อ เบอร์ ที่อยู่ สลิป และแชทของลูกค้า จะถูกลบ แนะนำให้กด "ส่งออก CSV" ในหน้าประวัติออเดอร์เก็บไว้ก่อน</div>
   <fieldset class="fs"><legend>สต๊อกวัตถุดิบ</legend>
    <label class="chk"><input type="radio" name="clrStock" value="restore" checked> คืนสต๊อกที่ออเดอร์เหล่านี้ตัดไป (เหมือนไม่เคยมีออเดอร์ทดสอบ)</label>
    <label class="chk"><input type="radio" name="clrStock" value="keep"> คงยอดสต๊อกปัจจุบันไว้ตามเดิม</label></fieldset>
   <label class="chk"><input type="checkbox" id="clrCounter" checked> เริ่มเลขออเดอร์ใหม่ที่ O0001</label>
   <label>พิมพ์คำว่า <b>ล้างประวัติ</b> เพื่อยืนยัน<input id="clrConfirm" autocomplete="off" placeholder="ล้างประวัติ"></label>`,async()=>{
    if($('#clrConfirm').value.trim()!=='ล้างประวัติ')throw new Error('กรุณาพิมพ์คำว่า "ล้างประวัติ" ให้ถูกต้องเพื่อยืนยัน');
    if(!window.GH_BACKEND?.clearOrders)throw new Error('ระบบนี้ไม่รองรับการล้างประวัติ');
    const restore=document.querySelector('input[name=clrStock]:checked')?.value!=='keep';
    let r;try{r=await GH_BACKEND.clearOrders(restore,$('#clrCounter').checked)}catch(x){throw new Error('ล้างไม่สำเร็จ: '+(x?.message||x))}
    toast(`ล้างประวัติแล้ว ${fmt(r?.orders||0,0)} ออเดอร์`+(restore?' · คืนสต๊อกแล้ว':''));setTimeout(()=>location.reload(),900)});
  const b=document.querySelector('#dlgForm [type=submit]');if(b){b.textContent='ล้างประวัติออเดอร์';b.classList.remove('pri');b.classList.add('danger')}}
function openContact(){const s=set();
  dialog(`<h2>ช่องทางติดต่อร้าน</h2><p class="small muted">ช่องที่กรอกจะแสดงให้ลูกค้าเห็นที่หน้าร้าน (ปุ่ม "ติดต่อร้าน" และท้ายหน้า) เว้นว่างช่องที่ไม่ใช้</p><div class="fgrid">
   <label>เบอร์โทรร้าน<input data-s="contact_phone" type="tel" inputmode="tel" maxlength="20" value="${esc(s.contact_phone||'')}" placeholder="0812345678"></label>
   <label>LINE ID หรือลิงก์ LINE OA<input data-s="contact_line" maxlength="120" value="${esc(s.contact_line||'')}" placeholder="@gohango"></label>
   <label>Facebook (ลิงก์เพจ)<input data-s="contact_facebook" maxlength="200" value="${esc(s.contact_facebook||'')}" placeholder="facebook.com/gohango"></label>
   <label>Instagram<input data-s="contact_instagram" maxlength="120" value="${esc(s.contact_instagram||'')}" placeholder="@gohango"></label>
   <label>อีเมล<input data-s="contact_email" type="email" maxlength="120" value="${esc(s.contact_email||'')}" placeholder="shop@example.com"></label></div>
   <label>ข้อความเพิ่มเติม<input data-s="contact_note" maxlength="120" value="${esc(s.contact_note||'')}" placeholder="เช่น ตอบแชท 08:00–20:00 น."></label>`,async()=>{
    const p={};document.querySelectorAll('#dlgForm [data-s]').forEach(el=>p[el.dataset.s]=el.value.trim());
    if(p.contact_phone&&p.contact_phone.replace(/[^0-9]/g,'').length<9)throw new Error('เบอร์โทรต้องมีอย่างน้อย 9 หลัก');
    if(p.contact_facebook&&!safeUrl(p.contact_facebook))throw new Error('ลิงก์ Facebook ไม่ถูกต้อง');
    if(p.contact_email&&!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p.contact_email))throw new Error('รูปแบบอีเมลไม่ถูกต้อง');
    await saveSettings(p);toast('บันทึกช่องทางติดต่อแล้ว')})}
/* stock: edit remaining quantity and value in one place */
function openStockEdit(iid){const i=S.ingredients[iid];if(!i)return;const cur=r2(stockMap()[iid]??0),c0=cpu(i),u=esc(i.usage_unit);
  dialog(`<h2>แก้ไขคงเหลือ / มูลค่า: ${esc(i.name)}</h2><p class="small muted">ในระบบตอนนี้ ${fmt(cur)} ${u} · ต้นทุน ${baht(c0)}/${u} · มูลค่า ${baht(Math.max(0,cur)*c0)}</p>
   <div class="fgrid"><label>คงเหลือจริง (${u})<input id="eQty" type="number" step="any" min="0" inputmode="decimal" value="${esc(cur)}" required></label>
   <label>ต้นทุนต่อหน่วย (บาท/${u})<input id="eCpu" type="number" step="any" min="0" inputmode="decimal" value="${esc(Math.round(c0*10000)/10000)}"></label>
   <label>มูลค่าคงเหลือรวม (บาท)<input id="eVal" type="number" step="any" min="0" inputmode="decimal" value="${esc(r2(Math.max(0,cur)*c0))}"></label></div>
   <p class="help">แก้ "มูลค่าคงเหลือรวม" ระบบจะคำนวณต้นทุนต่อหน่วยให้ใหม่ (มูลค่า ÷ คงเหลือ) · แก้คงเหลือ ระบบบันทึกส่วนต่างเป็นรายการ "ปรับยอด" ในประวัติสต๊อก</p>
   <label>หมายเหตุ<input id="mNote" maxlength="120" placeholder="เช่น นับสต๊อกสิ้นวัน, ปรับราคาตามใบเสร็จ"></label>`,async()=>{
    const q=$('#eQty').value===''?NaN:+$('#eQty').value,c=$('#eCpu').value===''?NaN:+$('#eCpu').value;
    if(!(q>=0))throw new Error('คงเหลือต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป');if(!(c>=0))throw new Error('ต้นทุนต่อหน่วยต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป');
    const dq=r2(q-(stockMap()[iid]??0)),dc=Math.abs(c-c0)>1e-6;if(!dq&&!dc)throw new Error('ไม่มีการเปลี่ยนแปลง');
    if(dc){const ps=+i.purchase_size>0?+i.purchase_size:1;await db.doc('ingredients/'+iid).update({purchase_price:Math.round(c*ps*10000)/10000,...(+i.purchase_size>0?{}:{purchase_size:1})})}
    if(dq)await db.collection('movements').add({created_at:Date.now(),type:'ADJUST',ref_id:'',note:$('#mNote').value.trim()||'แก้ไขยอดคงเหลือ',lines:[{ingredient_id:iid,qty_change:dq,unit_cost:Math.round(c*10000)/10000}]});
    toast('บันทึกแล้ว: '+i.name+(dq?` คงเหลือ ${fmt(q)} ${i.usage_unit}`:'')+(dc?` ต้นทุน ${baht(c)}/${i.usage_unit}`:''))})}
function stockEditInput(id){const q=+$('#eQty').value||0,c=+$('#eCpu').value||0,v=+$('#eVal').value||0;
  if(id==='eVal'){if(q>0)$('#eCpu').value=Math.round(v/q*10000)/10000}else $('#eVal').value=r2(q*c)}

/* ---------- edit dialogs ---------- */
const SPEC={
 ingredients:{t:'วัตถุดิบ',p:'I',f:[['name','ชื่อวัตถุดิบ','text'],['category','หมวด','text'],['usage_unit','หน่วยที่ใช้ในสูตร (g, ml, ชิ้น)','text'],['purchase_unit','หน่วยที่ซื้อ','text'],['purchase_size','1 หน่วยซื้อ = กี่หน่วยใช้','num'],['purchase_price','ราคาซื้อต่อหน่วยซื้อ (บาท)','num'],['opening_stock','สต๊อกตั้งต้น (หน่วยใช้)','num','new'],['min_stock','จุดสั่งซื้อ/ขั้นต่ำ','num'],['par_stock','ระดับสต๊อกเต็ม','num'],['supplier','ผู้ขาย','text'],['active','ใช้งาน','bool']]},
 menus:{t:'เมนู',p:'M',f:[['name_th','ชื่อเมนู','text'],['description','คำอธิบาย','text'],['base_price','ราคาฐาน (บาท)','num'],['extra_cost','ต้นทุนอื่นต่อชิ้น เช่น ซอส ฉลาก (บาท)','num'],['sort_order','ลำดับแสดง','num'],['allergens','สารก่อภูมิแพ้','text'],['spicy_allowed','ให้ลูกค้าเลือกระดับความเผ็ด','bool'],['active','เปิดขาย','bool']],recipe:'scale',fill:true},
 fillings:{t:'ไส้',p:'F',f:[['name_th','ชื่อไส้','text'],['add_price','ราคาบวกเพิ่ม (บาท)','num'],['spicy_allowed','ปรับความเผ็ดได้','bool'],['active','เปิดขาย','bool']],recipe:'plain'},
 sizes:{t:'ขนาด',p:'Z',f:[['name_th','ชื่อขนาด','text'],['description','คำอธิบาย','text'],['rice_multiplier','ตัวคูณข้าว (เทียบ M)','num'],['filling_multiplier','ตัวคูณไส้ (เทียบ M)','num'],['add_price','ราคาบวก/ลด (บาท)','num'],['extra_cost','ต้นทุนอื่นต่อชิ้น เช่น กล่อง ห่อ (บาท)','num'],['sort_order','ลำดับแสดง','num'],['active','เปิดขาย','bool']]},
 spices:{t:'ระดับความเผ็ด',p:'S',f:[['name_th','ชื่อระดับ','text'],['level','ระดับ (0 = ไม่เผ็ด)','num'],['add_price','ราคาบวกเพิ่ม (บาท)','num'],['sort_order','ลำดับแสดง','num'],['active','เปิดใช้','bool']],recipe:'plain'}
};
function nextId(col,p){let n=0;Object.keys(S[col]).forEach(id=>{const m=id.match(/(\d+)$/);if(m&&id.startsWith(p))n=Math.max(n,+m[1])});const w=col==='ingredients'?3:col==='spices'?1:2;return p+String(n+1).padStart(w,'0')}
const ingOpts=v=>list('ingredients').map(i=>`<option value="${esc(i.id)}"${i.id===v?' selected':''}>${esc(i.id)} ${esc(i.name)} (${esc(i.usage_unit)})${yes(i.active)?'':' [ปิด]'}</option>`).join('');
const rrow=(mode,r={})=>`<div class="rrow${mode==='scale'?'':' noscale'}"><select data-r="ing" aria-label="วัตถุดิบ">${ingOpts(r.ingredient_id)}</select><input data-r="qty" type="number" step="any" min="0" value="${esc(r.qty??'')}" aria-label="ปริมาณ" placeholder="ปริมาณ">${mode==='scale'?`<select data-r="scale" aria-label="คูณตามขนาด"><option value="rice"${r.scale!=='fixed'?' selected':''}>คูณตามขนาด</option><option value="fixed"${r.scale==='fixed'?' selected':''}>เท่าเดิมทุกขนาด</option></select>`:''}<button type="button" data-rdel aria-label="ลบแถว">✕</button></div>`;
let dlgSave=null,curModeV='plain';
/* ---------- menu photos (one per size) ---------- */
let imgDraft={},imgMenuName='';
const imgCell=z=>{const v=imgDraft[z.id];return `<div class="imgcell"><div class="imgbox">${imgOK(v)?`<img src="${esc(v)}" alt="รูป${esc(imgMenuName)} ขนาด${esc(z.name_th)}">`:'<span class="small muted">ยังไม่มีรูป</span>'}</div><b class="small">ขนาด${esc(z.name_th)}</b><label class="slipbtn imgbtn"><input class="vh" type="file" accept="image/*" data-menuimg="${esc(z.id)}">${v?'เปลี่ยนรูป':'เพิ่มรูป'}</label>${v?`<button type="button" data-imgdel="${esc(z.id)}">ลบรูป</button>`:''}</div>`};
const redrawImgs=()=>{const el=document.querySelector('#dlgForm .imgedit');if(el)el.innerHTML=list('sizes').map(imgCell).join('')};
const compressMenuImg=f=>compressImg(f,[[900,.82],[800,.78],[700,.72],[600,.66],[500,.6]],260000);
function dialog(html,onSave){const f=$('#dlgForm');f.innerHTML=html+`<p class="err" id="dlgErr"></p><div class="dlgbtns"><button type="button" data-close>ยกเลิก</button><button class="pri" type="submit">บันทึก</button></div>`;dlgSave=onSave;$('#dlg').showModal()}
function openEdit(col,id){
  const sp=SPEC[col];curModeV=sp.recipe||'plain';const isNew=!id,cur=isNew?{active:'Y',spicy_allowed:'Y',rice_multiplier:1,filling_multiplier:1,add_price:0,recipe:[],fillings:[]}:{...S[col][id]};
  const fields=sp.f.map(([k,l,t,only])=>{const dis=only==='new'&&!isNew;if(t==='bool')return `<label class="chk"><input type="checkbox" data-f="${k}" ${(k==='spicy_allowed'?cur[k]!=='N':yes(cur[k]))?'checked':''}> ${l}</label>`;return `<label>${l}<input data-f="${k}" ${t==='num'?'type="number" step="any"':''} value="${esc(cur[k]??'')}" ${dis?'disabled title="แก้ยอดผ่านปุ่มรับเข้า/นับสต๊อก"':''}></label>`}).join('');
  const bySize=col==='menus'||col==='fillings';
  imgDraft={...(col==='menus'&&cur.images||{})};imgMenuName=cur.name_th||'';
  const photos=col==='menus'?`<h3>รูปเมนู</h3><p class="small muted">แยกตามขนาด เลือกรูปจากเครื่องหรือถ่ายใหม่ได้ ระบบย่อรูปให้เอง กด "บันทึก" เพื่อใช้รูปใหม่</p><div class="imgedit">${list('sizes').map(imgCell).join('')}</div>`:'';
  const baseFor=z=>{const rm=+z.rice_multiplier||1,fm=+z.filling_multiplier||1;return (cur.recipe||[]).map(r=>({ingredient_id:r.ingredient_id,qty:Math.round(r.qty*(col==='menus'?(r.scale==='fixed'?1:rm):fm)*1000)/1000}))};
  const recipe=!sp.recipe?'':bySize?`<h3>สูตรแยกตามขนาด (ปริมาณต่อ 1 ชิ้น)</h3><p class="small muted">ใส่วัตถุดิบและปริมาณจริงของแต่ละขนาด ระบบจะตัดสต๊อกและคิดต้นทุนตามสูตรของขนาดที่ลูกค้าเลือก</p>${list('sizes').map(z=>`<div class="szrec"><h4>ขนาด${esc(z.name_th)}${yes(z.active)?'':' (ปิดขายอยู่)'}</h4><div class="rrows" data-size="${esc(z.id)}">${(Array.isArray(cur.recipe_by_size?.[z.id])?cur.recipe_by_size[z.id]:baseFor(z)).map(r=>rrow('plain',r)).join('')}</div><button type="button" data-radd="${esc(z.id)}">+ เพิ่มวัตถุดิบ (ขนาด${esc(z.name_th)})</button></div>`).join('')}`
    :`<h3>สูตรต่อ 1 ชิ้น</h3><div id="rrows">${(cur.recipe||[]).map(r=>rrow(sp.recipe,r)).join('')}</div><button type="button" id="radd">+ เพิ่มวัตถุดิบในสูตร</button>`;
  const fill=sp.fill?`<h3>ไส้ที่ลูกค้าเลือกได้</h3><div class="fgrid">${list('fillings').map(f=>`<label class="chk"><input type="checkbox" data-fill="${esc(f.id)}" ${(cur.fillings||[]).includes(f.id)?'checked':''}> ${esc(f.name_th)}</label>`).join('')}</div>`:'';
  dialog(`<h2>${isNew?'เพิ่ม':'แก้ไข'}${sp.t}</h2><label>รหัส<input id="fId" value="${esc(id||nextId(col,sp.p))}" ${isNew?'':'disabled'} pattern="[A-Za-z0-9_-]+" required></label><div class="fgrid">${fields}</div>${photos}${fill}${recipe}<p class="small muted">ไม่ลบข้อมูล ใช้การปิดใช้งานแทน เพื่อให้ออเดอร์เก่ายังอ้างอิงได้</p>`,async()=>{
    const nid=$('#fId').value.trim();if(!/^[A-Za-z0-9_-]+$/.test(nid))throw new Error('รหัสใช้ได้เฉพาะ A-Z, 0-9');if(isNew&&S[col][nid])throw new Error('รหัสนี้มีอยู่แล้ว');
    const o={...cur};document.querySelectorAll('#dlgForm [data-f]').forEach(el=>{const k=el.dataset.f,t=sp.f.find(x=>x[0]===k)[2];if(el.disabled)return;o[k]=t==='bool'?(el.checked?'Y':'N'):t==='num'?(el.value===''?0:+el.value):el.value.trim()});
    const rowsOf=sel2=>[...document.querySelectorAll(sel2)].map(r=>({ingredient_id:r.querySelector('[data-r=ing]').value,qty:+r.querySelector('[data-r=qty]').value||0})).filter(r=>r.ingredient_id&&r.qty>0);
    if(bySize){o.recipe_by_size={};document.querySelectorAll('#dlgForm .rrows[data-size]').forEach(el=>{o.recipe_by_size[el.dataset.size]=rowsOf(`#dlgForm .rrows[data-size="${CSS.escape(el.dataset.size)}"] .rrow`)})}
    else if(sp.recipe)o.recipe=[...document.querySelectorAll('#rrows .rrow')].map(r=>({ingredient_id:r.querySelector('[data-r=ing]').value,qty:+r.querySelector('[data-r=qty]').value||0,...(sp.recipe==='scale'?{scale:r.querySelector('[data-r=scale]').value}:{})})).filter(r=>r.ingredient_id&&r.qty>0);
    if(sp.fill)o.fillings=[...document.querySelectorAll('#dlgForm [data-fill]:checked')].map(x=>x.dataset.fill);
    if(!(o.name_th||o.name))throw new Error('กรุณากรอกชื่อ');
    if(col==='menus'){const imgs={},old=cur.images||{};for(const z of list('sizes')){let v=imgDraft[z.id];if(!v)continue;
        if(v.startsWith('data:')&&window.GH_BACKEND?.uploadMenuImage){try{v=await GH_BACKEND.uploadMenuImage(nid,z.id,v,old[z.id])}catch(x){throw new Error('อัปโหลดรูปไม่สำเร็จ: '+(x?.message||x))}}
        imgs[z.id]=v}
      o.images=imgs;if(window.GH_BACKEND?.removeMenuImages)GH_BACKEND.removeMenuImages(Object.values(old).filter(u=>!Object.values(imgs).includes(u))).catch(()=>{})}
    await db.doc(col+'/'+nid).set(o);toast('บันทึก'+sp.t+'แล้ว')})}
function openMove(type,iid){
  const i=S.ingredients[iid];const cur=stockMap()[iid]??0;const u=esc(i.usage_unit);
  const body=type==='IN'?`<div class="fgrid"><label>จำนวนที่ซื้อ (${esc(i.purchase_unit)})<input id="mQty" type="number" step="any" min="0" required></label><label>ราคาซื้อต่อ ${esc(i.purchase_unit)} (บาท)<input id="mPrice" type="number" step="any" min="0" value="${esc(i.purchase_price)}"></label></div><p class="small muted">1 ${esc(i.purchase_unit)} = ${fmt(i.purchase_size)} ${u} · ถ้าราคาเปลี่ยน ระบบจะใช้ราคาล่าสุดเป็นต้นทุน</p>`
   :type==='WASTE'?`<label>จำนวนที่ทิ้ง (${u})<input id="mQty" type="number" step="any" min="0" required></label>`
   :`<label>นับได้จริง (${u})<input id="mQty" type="number" step="any" min="0" required></label><p class="small muted">ระบบจะบันทึกส่วนต่างจากยอดในระบบ (${fmt(cur)} ${u}) เป็นรายการปรับยอด</p>`;
  dialog(`<h2>${esc(MV_TH[type])}: ${esc(i.name)}</h2><p>คงเหลือในระบบ <b>${fmt(cur)} ${u}</b></p>${body}<label>เลขอ้างอิง (เช่น PO-002)<input id="mRef"></label><label>หมายเหตุ<input id="mNote"></label>`,async()=>{
    const v=+$('#mQty').value;if(!($('#mQty').value!==''&&v>=0))throw new Error('กรุณากรอกจำนวน');let q,uc=cpu(i);
    if(type==='IN'){const np=$('#mPrice').value===''?+i.purchase_price:+$('#mPrice').value;q=v*(+i.purchase_size||1);uc=+i.purchase_size>0?np/i.purchase_size:0;if(np!==+i.purchase_price)await db.doc('ingredients/'+iid).update({purchase_price:np})}
    else if(type==='WASTE')q=-v;else q=v-(stockMap()[iid]??0);
    if(!q)throw new Error('ไม่มีส่วนต่าง ไม่ต้องบันทึก');
    await db.collection('movements').add({created_at:Date.now(),type,ref_id:$('#mRef').value.trim(),note:$('#mNote').value.trim(),lines:[{ingredient_id:iid,qty_change:r2(q),unit_cost:r2(uc)}]});toast('บันทึก'+MV_TH[type]+'แล้ว')})}
function renderHours(){const s=set(),el=$('#aHours');if(!el)return;const paused=yes(s.pause_orders),now=new Date();
  const wk=[1,2,3,4,5,6,0].map(i=>{const w=(s.week_hours||{})[i]||{};const c=!!w.closed;return `<tr${i===now.getDay()?' style="background:var(--soft)"':''}><td>${DAY_TH[i]}</td><td>${c?'<span class="pill p-bad">ปิด</span>':esc((w.open||s.open_time)+'–'+(w.close||s.close_time)+' น.')}</td></tr>`}).join('');
  const sp=specials().filter(x=>x.date>=dstr(Date.now())).sort((a,b)=>a.date.localeCompare(b.date));
  el.innerHTML=`<div class="hstat"><div><div class="big">${isOpen()?'ตอนนี้: เปิดรับออเดอร์':'ตอนนี้: ปิดรับออเดอร์'}</div><div class="small">${openLineHtml()}</div></div>
    <button type="button" id="pauseBtn" class="${paused?'pri':'dark'}">${paused?'เปิดรับออเดอร์อีกครั้ง':'ปิดรับออเดอร์ชั่วคราว'}</button></div>
   <div class="cols2" style="margin:0"><div><div class="secHead" style="margin-top:4px"><h3 style="margin:0">เวลาปกติแต่ละวัน</h3><button type="button" id="editWeek">แก้ไขเวลาแต่ละวัน</button></div><table class="wk"><tbody>${wk}</tbody></table></div>
   <div><div class="secHead" style="margin-top:4px"><h3 style="margin:0">วันพิเศษ / วันหยุด</h3><button type="button" id="addDay">+ เพิ่มวันพิเศษ</button></div>
   ${sp.length?`<table class="wk"><tbody>${sp.map(x=>`<tr><td>${esc(x.date)}</td><td>${x.closed?'<span class="pill p-bad">ปิดทั้งวัน</span>':esc((x.open||'')+'–'+(x.close||'')+' น.')}${x.note?`<div class="small muted">${esc(x.note)}</div>`:''}</td><td><button type="button" data-delday="${esc(x.date)}">${armed==='dd'+x.date?'ยืนยันลบ':'ลบ'}</button></td></tr>`).join('')}</tbody></table>`:'<p class="small muted">ยังไม่มีวันพิเศษ วันที่เพิ่มไว้จะใช้แทนเวลาปกติของวันนั้น</p>'}</div></div>`}
async function saveSettings(patch){await db.doc('config/settings').update(patch)}
function openWeek(){const s=set();
  dialog(`<h2>เวลาเปิด-ปิดรับออเดอร์แต่ละวัน</h2><table class="wk"><thead><tr><th>วัน</th><th>เปิดร้าน</th><th>เปิดรับ</th><th>ปิดรับ</th></tr></thead><tbody>${[1,2,3,4,5,6,0].map(i=>{const w=(s.week_hours||{})[i]||{};return `<tr><td>${DAY_TH[i]}</td><td><input type="checkbox" data-wo="${i}" ${w.closed?'':'checked'} aria-label="เปิดวัน${DAY_TH[i]}" style="width:22px;min-height:22px"></td><td><input type="time" data-wa="${i}" value="${esc(w.open||s.open_time)}"></td><td><input type="time" data-wb="${i}" value="${esc(w.close||s.close_time)}"></td></tr>`}).join('')}</tbody></table><p class="small muted">เอาเครื่องหมายถูกออกในวันที่ร้านปิดทั้งวัน</p>`,async()=>{
    const wh={};for(let i=0;i<7;i++){const a=$(`[data-wa="${i}"]`).value,b=$(`[data-wb="${i}"]`).value,open=$(`[data-wo="${i}"]`).checked;if(open&&hm(b)<=hm(a))throw new Error('วัน'+DAY_TH[i]+': เวลาปิดต้องหลังเวลาเปิด');wh[i]={open:a,close:b,closed:!open}}
    await saveSettings({week_hours:wh});toast('บันทึกเวลาแต่ละวันแล้ว')})}
function openDay(){const s=set();
  dialog(`<h2>เพิ่มวันพิเศษ / วันหยุด</h2><div class="fgrid"><label>วันที่<input type="date" id="spDate" value="${dstr(Date.now())}" required></label>
    <label>รูปแบบ<select id="spMode"><option value="closed">ปิดทั้งวัน</option><option value="hours">เปิดเวลาพิเศษ</option></select></label>
    <label>เปิดรับ<input type="time" id="spA" value="${esc(s.open_time)}"></label><label>ปิดรับ<input type="time" id="spB" value="${esc(s.close_time)}"></label></div>
    <label>หมายเหตุให้ลูกค้าเห็น (ไม่บังคับ)<input id="spNote" maxlength="80" placeholder="เช่น หยุดสอบปลายภาค, เปิดครึ่งวัน"></label>`,async()=>{
    const date=$('#spDate').value,closed=$('#spMode').value==='closed',a=$('#spA').value,b=$('#spB').value,note=$('#spNote').value.trim();
    if(!date)throw new Error('กรุณาเลือกวันที่');if(!closed&&hm(b)<=hm(a))throw new Error('เวลาปิดต้องหลังเวลาเปิด');
    const today=dstr(Date.now());const list2=specials().filter(x=>x.date!==date&&x.date>=today);list2.push(closed?{date,closed:true,note}:{date,closed:false,open:a,close:b,note});list2.sort((x,y)=>x.date.localeCompare(y.date));
    await saveSettings({special_days:list2});toast('บันทึกวันพิเศษแล้ว')})}
function openPause(){const s=set();if(yes(s.pause_orders)){saveSettings({pause_orders:'no'}).then(()=>toast('เปิดรับออเดอร์อีกครั้งแล้ว')).catch(()=>toast('บันทึกไม่สำเร็จ'));return}
  dialog(`<h2>ปิดรับออเดอร์ชั่วคราว</h2><p>ลูกค้าจะสั่งไม่ได้จนกว่าจะกด "เปิดรับออเดอร์อีกครั้ง"</p><label>ข้อความให้ลูกค้าเห็น (ไม่บังคับ)<input id="psNote" maxlength="80" value="${esc(s.pause_note||'')}" placeholder="เช่น วัตถุดิบหมดแล้ว ขอบคุณค่ะ"></label>`,async()=>{
    await saveSettings({pause_orders:'yes',pause_note:$('#psNote').value.trim()});toast('ปิดรับออเดอร์ชั่วคราวแล้ว')})}
function openSettings(){const s=set();
  const num=(k,l)=>`<label>${l}<input data-s="${k}" type="number" step="any" value="${esc(s[k])}"></label>`;
  dialog(`<h2>ตั้งค่าระบบ</h2><div class="fgrid"><label>ชื่อร้าน<input data-s="shop_name" value="${esc(s.shop_name)}"></label><label>เลขพร้อมเพย์รับเงิน (เบอร์มือถือ หรือเลขบัตร/นิติบุคคล 13 หลัก)<input data-s="promptpay_id" inputmode="numeric" value="${esc(s.promptpay_id)}"></label><label>ชื่อบัญชีที่แสดงใต้ QR<input data-s="promptpay_name" value="${esc(s.promptpay_name)}"></label><label>ข้อความเสียงเมื่อมีออเดอร์ใหม่<input data-s="alert_text" maxlength="60" value="${esc(s.alert_text)}"></label><label>ข้อความเสียงเมื่อลูกค้าทักแชท<input data-s="chat_alert_text" maxlength="60" value="${esc(s.chat_alert_text)}"></label><label>รูปแบบ QR ชำระเงิน<select data-s="pay_mode"><option value="image">ใช้รูปโปสเตอร์ QR ของร้าน (ลูกค้ากรอกยอดเอง)</option><option value="generated"${s.pay_mode==='generated'?' selected':''}>สร้าง QR พร้อมยอดเงินอัตโนมัติจากเลขพร้อมเพย์</option></select></label>${num('base_wait_min','เวลารอขั้นต่ำ (นาที)')}${num('base_wait_max','เวลารอสูงสุด (นาที)')}${num('per_queue_minutes','บวกเพิ่มต่อคิว (นาที)')}${num('delivery_fee_flat','ค่าส่ง (บาท, 0 = ไม่คิดค่าส่ง)')}${num('free_delivery_min','ส่งฟรีเมื่อสั่งครบ (บาท, 0 = ไม่มี)')}<label style="grid-column:1/-1">คำอธิบายค่าส่ง (แสดงให้ลูกค้าเห็นตอนสั่ง)<textarea data-s="delivery_note" maxlength="300">${esc(s.delivery_note)}</textarea></label>${num('vat_rate','VAT (%)')}${num('max_qty_per_item','จำนวนสูงสุดต่อรายการ')}<label>ตัดสต๊อกเมื่อ<select data-s="stock_deduct_trigger"><option value="on_order_confirmed">ลูกค้ากดยืนยันการสั่งซื้อ</option><option value="on_order_completed"${s.stock_deduct_trigger==='on_order_completed'?' selected':''}>ทำออเดอร์เสร็จ</option></select></label></div>
  <h3>สถานะที่นับเป็นคิวก่อนหน้า</h3><div class="fgrid">${['pending','cooking','ready'].map(k=>`<label class="chk"><input type="checkbox" data-q="${k}" ${qStatuses().includes(k)?'checked':''}> ${ST_TH[k]}</label>`).join('')}</div>
  <label class="chk"><input type="checkbox" data-b="restore_stock_on_cancel" ${yes(s.restore_stock_on_cancel)?'checked':''}> ยกเลิกออเดอร์แล้วคืนวัตถุดิบเข้าสต๊อก</label><label class="chk"><input type="checkbox" data-b="block_order_if_insufficient" ${yes(s.block_order_if_insufficient)?'checked':''}> วัตถุดิบไม่พอ ไม่ให้สั่ง และปิดตัวเลือกที่ทำไม่ได้</label>`,async()=>{
    const o={...(S.settings||{})};document.querySelectorAll('#dlgForm [data-s]').forEach(el=>o[el.dataset.s]=el.type==='number'?+el.value:el.value.trim());
    document.querySelectorAll('#dlgForm [data-b]').forEach(el=>o[el.dataset.b]=el.checked?'yes':'no');
    o.queue_count_statuses=[...document.querySelectorAll('#dlgForm [data-q]:checked')].map(x=>x.dataset.q);
    if(+o.base_wait_max<+o.base_wait_min)throw new Error('เวลารอสูงสุดต้องไม่น้อยกว่าขั้นต่ำ');
    if(o.promptpay_id&&!ppPayload(o.promptpay_id,1))throw new Error('เลขพร้อมเพย์ต้องเป็นเบอร์มือถือ 10 หลัก หรือเลข 13 หลัก');
    await db.doc('config/settings').set(o);toast('บันทึกค่าตั้งแล้ว')})}

/* ---------- chat per order ---------- */
let chatUnsub=null,chatCur=null,chatImg=null;const chatPrevAt={};let chatWatchInit=false;
const custUnread=o=>(+o.chat_s_at||0)>(+o.cust_seen_at||0);
const shopUnread=o=>(+o.chat_c_at||0)>(+o.shop_seen_at||0);
const chatBtn=(o,role)=>{const u=role==='shop'?shopUnread(o):custUnread(o);return `<button type="button" data-chat="${esc(o.id)}">${role==='shop'?'แชทกับลูกค้า':'แชทกับร้าน'}${u?'<span class="badge">ใหม่</span>':''}</button>`};
function openChat(oid){const o=S.orders[oid];if(!o||!db||!o.uid)return;const role=view()==='back'&&canEdit?'shop':'customer';if(role==='customer'&&!devOrders.includes(oid))return;
  chatCur={oid,role,uid:o.uid};chatImg=null;$('#chatTitle').textContent=(role==='shop'?'แชทกับลูกค้า · ':'แชทกับร้าน · ')+oid;
  $('#chatList').innerHTML='<p class="small muted">กำลังโหลดข้อความ…</p>';$('#chatText').value='';showChatImg();$('#chatDlg').showModal();
  chatUnsub?.();chatUnsub=db.collection('customers/'+o.uid+'/chats/'+oid+'/msgs').orderBy('at').limit(300).onSnapshot(q=>{renderChat(q.docs.map(x=>x.data()));markSeen()},()=>{$('#chatList').innerHTML='<p class="small muted">โหลดแชทไม่ได้ ลองปิดแล้วเปิดใหม่</p>'});
  markSeen()}
let seenBusy=false;
function markSeen(){if(!chatCur||seenBusy)return;const o=S.orders[chatCur.oid];if(!o)return;const f=chatCur.role==='shop'?'shop_seen_at':'cust_seen_at';const last=chatCur.role==='shop'?+o.chat_c_at||0:+o.chat_s_at||0;
  if(!last||(+o[f]||0)>=last)return;seenBusy=true;db.doc('queue/'+chatCur.oid).update({[f]:Date.now()}).catch(()=>{}).finally(()=>{seenBusy=false})}
function renderChat(ms){const el=$('#chatList');if(!chatCur)return;ms=ms.slice().sort((x,y)=>(+x.at||0)-(+y.at||0));
  if(!ms.length){el.innerHTML=`<p class="small muted">${chatCur.role==='shop'?'ยังไม่มีข้อความ ส่งข้อความหาลูกค้าได้เลย':'ยังไม่มีข้อความ สอบถามร้านได้เลย เช่น จุดส่ง หรือเวลาที่สะดวก'}</p>`;return}
  el.innerHTML=ms.map(m=>{const me=m.from===chatCur.role;const img=slipOK(m.img)?`<img src="${m.img}" alt="รูปในแชท" loading="lazy">`:'';
    return `<div class="msg${me?' me':''}">${me?'':`<div class="who">${m.from==='shop'?'ร้าน GOHANGO':'ลูกค้า'}</div>`}${img}${esc(m.text||'')}<time>${tstr(m.at||Date.now())} น.</time></div>`}).join('');
  el.scrollTop=el.scrollHeight}
function showChatImg(){$('#chatPrev').innerHTML=chatImg?`<img src="${chatImg}" alt="รูปที่จะส่ง"><button type="button" id="chatImgDel">เอารูปออก</button>`:''}
function closeChat(){chatUnsub?.();chatUnsub=null;chatCur=null;chatImg=null}
async function sendChat(){if(!chatCur)return;const text=$('#chatText').value.trim();if(!text&&!chatImg)return;const btn=$('#chatSend');btn.disabled=true;
  const now=Date.now(),c=chatCur;
  try{await db.collection('customers/'+c.uid+'/chats/'+c.oid+'/msgs').add({from:c.role,text:text.slice(0,500),img:chatImg||null,at:now});
    await db.doc('queue/'+c.oid).update(c.role==='shop'?{chat_s_at:now,shop_seen_at:now}:{chat_c_at:now,cust_seen_at:now});
    $('#chatText').value='';chatImg=null;showChatImg()}catch(e){toast('ส่งข้อความไม่สำเร็จ ลองอีกครั้ง')}finally{btn.disabled=false;$('#chatText').focus()}}
function renderChatBanners(){
  const cb=$('#chatBanner');if(cb){const ids=devOrders.filter(id=>S.orders[id]&&custUnread(S.orders[id]));
    cb.innerHTML=ids.length?`<div class="cbanner"><span>ร้านส่งข้อความถึงคุณ · ออเดอร์ ${ids.map(esc).join(', ')}</span><button type="button" data-chat="${esc(ids[ids.length-1])}">เปิดแชท</button></div>`:''}
  const sb=$('#shopChatBanner');if(sb&&canEdit){const os=list('orders').filter(o=>shopUnread(o));
    sb.innerHTML=os.length?`<div class="cbanner"><span>ลูกค้าทักแชทมา ${os.length} ออเดอร์</span><span class="acts">${os.map(o=>`<button type="button" data-chat="${esc(o.id)}">เปิดแชท ${esc(o.id)}</button>`).join('')}</span></div>`:''}}
function chatWatch(m){const role=view()==='back'&&canEdit?'shop':'customer';
  for(const[id,o] of Object.entries(m)){const t=role==='shop'?+o.chat_c_at||0:+o.chat_s_at||0;const prev=chatPrevAt[id];chatPrevAt[id]=t;
    if(!chatWatchInit||prev===undefined||t<=prev)continue;if(chatCur&&chatCur.oid===id)continue;
    if(role==='shop'){toast('ข้อความใหม่จากลูกค้า '+id);if(soundOn){chime();setTimeout(()=>say(String(set().chat_alert_text||'ลูกค้าทักแชทมา')),700)}}
    else if(devOrders.includes(id)){toast('ร้านส่งข้อความถึงคุณ (ออเดอร์ '+id+')');chime();try{navigator.vibrate?.([200,100,200])}catch(e){}}}
  chatWatchInit=true}

/* ---------- new-order sound alert ---------- */
let soundOn=false,actx=null,thVoice=null;
function pickVoice(){try{const vs=speechSynthesis.getVoices();thVoice=vs.find(v=>/^th(-|_|$)/i.test(v.lang))||null}catch(e){thVoice=null}}
try{pickVoice();speechSynthesis.onvoiceschanged=pickVoice}catch(e){}
function chime(){try{if(!actx)return;const t=actx.currentTime;[[880,0],[1175,.18],[1568,.36]].forEach(([f,d])=>{const o=actx.createOscillator(),g=actx.createGain();o.type='sine';o.frequency.value=f;g.gain.setValueAtTime(0,t+d);g.gain.linearRampToValueAtTime(.35,t+d+.02);g.gain.exponentialRampToValueAtTime(.001,t+d+.45);o.connect(g).connect(actx.destination);o.start(t+d);o.stop(t+d+.5)})}catch(e){}}
function say(text){try{if(!('speechSynthesis' in window))return false;pickVoice();const u=new SpeechSynthesisUtterance(text);u.lang='th-TH';if(thVoice)u.voice=thVoice;u.rate=1;speechSynthesis.cancel();speechSynthesis.speak(u);return !!thVoice}catch(e){return false}}
function alertNew(n){chime();setTimeout(()=>{const t=String(set().alert_text||'รับลูกค้าเร็ว');say(n>1?t+' '+n+' ออเดอร์':t)},700)}
function enableSound(){try{actx=actx||new (window.AudioContext||window.webkitAudioContext)();actx.resume?.()}catch(e){}soundOn=true;
  const b=$('#soundBtn');b.textContent='เสียงแจ้งเตือน: เปิด';b.classList.add('on');toast(('speechSynthesis' in window)&&thVoice?'เปิดเสียงแล้ว มีออเดอร์ใหม่จะพูดแจ้งเตือน':'เปิดเสียงแล้ว เครื่องนี้ไม่มีเสียงพูดภาษาไทย จะใช้เสียงกริ่ง');pickVoice();
  $('#soundNote').textContent=('speechSynthesis' in window)&&thVoice?'เมื่อมีออเดอร์ใหม่ จะมีเสียงกริ่งและเสียงพูดแจ้งเตือน (เปิดหน้านี้ค้างไว้)':'เครื่องนี้ไม่มีเสียงพูดภาษาไทย จะใช้เสียงกริ่งแจ้งเตือนแทน (เปิดหน้านี้ค้างไว้)';
  chime();setTimeout(()=>say(String(set().alert_text||'รับลูกค้าเร็ว')),700)}
let knownOrders=null;
const prevSt={};
function checkNewOrders(m){const ids=Object.keys(m);
  for(const[id,o] of Object.entries(m)){if(prevSt[id]&&prevSt[id]!=='cancelled'&&o.status==='cancelled'&&o.cancelled_by==='customer'&&view()==='back'){toast('ลูกค้ายกเลิกออเดอร์ '+id+' แล้ว');if(soundOn)chime()}prevSt[id]=o.status}
  if(knownOrders===null){knownOrders=new Set(ids);return}
  const fresh=ids.filter(id=>!knownOrders.has(id));ids.forEach(id=>knownOrders.add(id));
  if(fresh.length&&view()==='back'&&canEdit){toast('มีออเดอร์ใหม่ '+fresh.join(', '));if(soundOn)alertNew(fresh.length)}}

/* ---------- routing & events ---------- */
let forced=window.GOHANGO_MODE==='back'?'back':'shop',embedded=false;
const shopPage=()=>location.hash==='#status'?'status':'order';
const view=()=>{if(forced)return forced;const h=location.hash.slice(1);return ['backoffice','admin','kitchen'].includes(h)?'back':'shop'};
function render(){const v=view();document.body.dataset.v=v;applyBrand();if(v==='back'){const hw=document.querySelector('header .wrap'),st=$('#status');for(const id of ['whoBar','soundBar0']){const e=document.getElementById(id);if(e&&e.parentNode!==hw)hw.insertBefore(e,st)}const sb=document.querySelector('.soundbar');if(sb&&sb.parentNode!==hw)hw.insertBefore(sb,st)}$('#v-shop').hidden=v!=='shop';$('#v-back').hidden=v!=='back';
  $('#modeTag').hidden=v!=='back';$('#toShop').hidden=v!=='back'||embedded;
  document.title=v==='back'?'GOHANGO หลังบ้าน':'GOHANGO สั่งข้าวปั้นออนไลน์';
  renderChatBanners();if(v==='shop'){const sp=shopPage();$('#pgOrder').hidden=sp!=='order';$('#pgStatus').hidden=sp!=='status';$('.topbar').hidden=sp!=='order';renderShop()}else{$('#gate').hidden=!ready||canEdit;$('#backApp').hidden=!canEdit;if(canEdit)refreshBack()}}
let raf=0;const rerender=()=>{if(!raf)raf=requestAnimationFrame(()=>{raf=0;render()})};
window.addEventListener('hashchange',()=>{render();window.scrollTo(0,0)});
document.addEventListener('click',e=>{if(!actx){try{actx=new (window.AudioContext||window.webkitAudioContext)()}catch(x){}}else if(actx.state==='suspended')actx.resume?.();const b=e.target.closest('button');if(!b)return;const d=b.dataset;
  if(d.menu)pickMenu(d.menu);
  else if(d.k){if(d.k==='spice_id')burst(b,S.spices[d.v]?.level);setOpt(d.k,d.v);if(d.k==='spice_id'&&+S.spices[d.v]?.level>0&&!matchMedia('(prefers-reduced-motion:reduce)').matches){const nb=document.querySelector(`[data-k="spice_id"][data-v="${CSS.escape(d.v)}"]`);nb?.classList.add('heat')}}
  else if(d.q&&!b.closest('dialog')){const n=sel.qty+(+d.q);if(n>=1&&n<=maxQty(sel)){sel.qty=n;renderShop()}}
  else if(b.id==='addCart'){if(!feasible(sel,sel.qty)){toast('วัตถุดิบไม่พอสำหรับจำนวนนี้');return}const i=cart.findIndex(c=>['menu_id','filling_id','size_id','spice_id'].every(k=>c[k]===sel[k]));const lim=+set().max_qty_per_item||20;if(i>=0)cart[i].qty=Math.min(lim,cart[i].qty+sel.qty);else cart.push({...sel});toast('ใส่ตะกร้าแล้ว: '+label(sel));sel={};renderShop()}
  else if(d.rm!==undefined){cart.splice(+d.rm,1);renderShop()}
  else if(d.hide){hidden.add(d.hide);renderMine()}
  else if(b.id==='goStatus')location.hash='status';
  else if(b.id==='orderMore')location.hash='shop';
  else if(b.id==='cbGo')$('.cart').scrollIntoView({behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'auto':'smooth'});
  else if(d.claim)sendSlip(d.claim);
  else if(d.viewslip)showSlip(d.viewslip);
  else if(d.rec){openRec.has(d.rec)?openRec.delete(d.rec):openRec.add(d.rec);refreshBack()}
  else if(d.chat)openChat(d.chat);
  else if(d.ccancel){const id=d.ccancel,o=S.orders[id],k='cx'+id;if(!o||!devOrders.includes(id)||o.status!=='awaiting_payment'||o.payment_status!=='unpaid'){toast('ออเดอร์นี้ยกเลิกเองไม่ได้แล้ว กรุณาทักแชทร้าน');return}
    if(armed===k){armed=null;b.disabled=true;GH_BACKEND.cancelMyOrder(id).then(()=>toast('ยกเลิกออเดอร์ '+id+' แล้ว')).catch(x=>{b.disabled=false;toast(x?.message||'ยกเลิกไม่สำเร็จ')})}else{armed=k;renderMine();setTimeout(()=>{if(armed===k){armed=null;renderMine()}},4000)}}
  else if(b.id==='trackBtn')openTrack();
  else if(b.id==='chatClose')$('#chatDlg').close();
  else if(b.id==='chatImgDel'){chatImg=null;showChatImg()}
  else if(b.id==='soundBtn'){if(soundOn){soundOn=false;b.textContent='เสียงแจ้งเตือน: ปิด';b.classList.remove('on');$('#soundNote').textContent='ปิดเสียงแจ้งเตือนแล้ว'}else enableSound()}
  else if(b.id==='soundTest'){if(!actx)try{actx=new (window.AudioContext||window.webkitAudioContext)()}catch(e){}actx?.resume?.();chime();setTimeout(()=>{if(!say(String(set().alert_text||'รับลูกค้าเร็ว')))$('#soundNote').textContent='เครื่องนี้ไม่มีเสียงพูดภาษาไทย จะได้ยินเฉพาะเสียงกริ่ง'},700)}
  else if(d.st)setStatus(d.o,d.st);
  else if(d.paid)confirmPay(d.paid,b);
  else if(d.cancel){if(armed===d.cancel){armed=null;setStatus(d.cancel,'cancelled')}else{armed=d.cancel;refreshBack();setTimeout(()=>{if(armed===d.cancel){armed=null;refreshBack()}},4000)}}
  else if(d.sub)openSub(d.sub);
  else if(d.new)openEdit(d.new);
  else if(d.edit)openEdit(d.edit,d.id);
  else if(d.mv)d.mv==='EDIT'?openStockEdit(d.i):openMove(d.mv,d.i);
  else if(d.tbl){const t=$('#t_'+d.tbl);if(t){t.hidden=!t.hidden;b.setAttribute('aria-expanded',String(!t.hidden));b.textContent=t.hidden?'ดูเป็นตาราง':'ซ่อนตาราง'}}
  else if(b.id==='oCsv')exportCsv(b);
  else if(b.id==='xcSave')saveExtraCosts(b);
  else if(b.id==='editBrand')openBrand();
  else if(b.id==='editContact')openContact();
  else if(b.id==='clearOrders')openClearOrders();
  else if(b.id==='logoDel'){logoDraft=null;logoPrev()}
  else if('contact' in d||b.id==='contactBtn'){renderContact();$('#contactDlg')?.showModal()}
  else if(b.id==='contactClose')$('#contactDlg').close();
  else if(d.slipdel){delete pendingSlip[d.slipdel];renderMine()}
  else if(b.id==='editSet')openSettings();
  else if(b.id==='editWeek')openWeek();
  else if(b.id==='addDay')openDay();
  else if(b.id==='pauseBtn')openPause();
  else if(d.delday){const k='dd'+d.delday;if(armed===k){armed=null;saveSettings({special_days:specials().filter(x=>x.date!==d.delday)}).then(()=>toast('ลบวันพิเศษแล้ว'))}else{armed=k;refreshBack();setTimeout(()=>{if(armed===k){armed=null;refreshBack()}},4000)}}
  else if(d.delex){const k='ex'+d.delex;if(armed===k){armed=null;db.doc('expenses/'+d.delex).delete().then(()=>toast('ลบแล้ว'))}else{armed=k;refreshBack();setTimeout(()=>{if(armed===k){armed=null;refreshBack()}},4000)}}
  else if(b.id==='radd')$('#rrows').insertAdjacentHTML('beforeend',rrow(curModeV));
  else if(d.radd)document.querySelector(`#dlgForm .rrows[data-size="${CSS.escape(d.radd)}"]`)?.insertAdjacentHTML('beforeend',rrow('plain'));
  else if('rdel' in d)b.closest('.rrow').remove();
  else if(d.imgdel){delete imgDraft[d.imgdel];redrawImgs()}
  else if('close' in d)$('#dlg').close();
});
document.addEventListener('submit',async e=>{e.preventDefault();
  if(e.target.id==='checkout')return placeOrder();
  if(e.target.id==='chatForm')return sendChat();
  if(e.target.id==='dlgForm'){const err=$('#dlgErr');err.textContent='';const btn=e.target.querySelector('[type=submit]');btn.disabled=true;try{await dlgSave();$('#dlg').close()}catch(x){err.textContent=x?.message||('บันทึกไม่สำเร็จ ('+(x?.code||x)+')')}finally{btn.disabled=false}}
  if(e.target.id==='exForm'){const amt=+$('#exAmt').value;if(!(amt>0))return toast('กรุณากรอกจำนวนเงิน');try{await db.collection('expenses').add({date:$('#exDate').value,category:$('#exCat').value.trim(),description:$('#exDesc').value.trim(),amount:amt,type:$('#exType').value});$('#exAmt').value='';$('#exDesc').value='';toast('บันทึกค่าใช้จ่ายแล้ว')}catch(x){toast('บันทึกไม่สำเร็จ')}}
});
$('#chatDlg').addEventListener('close',closeChat);
document.addEventListener('change',async e=>{const t=e.target;
  if(t.matches?.('input[data-menuimg]')){const f=t.files?.[0],z=t.dataset.menuimg;t.value='';if(!f)return;
    if(!/^image\//.test(f.type)&&!/\.(heic|heif|jpe?g|png|webp)$/i.test(f.name)){toast('กรุณาเลือกไฟล์รูปภาพ');return}
    try{toast('กำลังเตรียมรูป…');imgDraft[z]=await compressMenuImg(f);redrawImgs()}catch(x){toast('เปิดรูปนี้ไม่ได้ ลองเลือกรูปอื่น หรือถ่ายภาพหน้าจอแล้วเลือกใหม่')}return}if(t.id==='chatFile'){const f=t.files?.[0];t.value='';if(!f)return;try{chatImg=await compressImg(f);showChatImg()}catch(x){toast('เปิดรูปนี้ไม่ได้')}return}
  if(!t.matches?.('input[data-slip]'))return;const f=t.files?.[0];if(!f)return;
  if(!/^image\//.test(f.type)&&!/\.(heic|heif|jpe?g|png|webp)$/i.test(f.name)){toast('กรุณาเลือกไฟล์รูปภาพ');return}
  const id=t.dataset.slip;t.value='';try{toast('กำลังเตรียมรูปสลิป…');pendingSlip[id]=await compressImg(f);renderMine();document.querySelector('.slipcheck')?.scrollIntoView({block:'nearest'})}catch(x){toast('เปิดรูปนี้ไม่ได้ ลองถ่ายภาพหน้าจอสลิปแล้วเลือกใหม่')}});
let fT=0;const FILTER_IDS=['oQ','oFrom','oTo','pFrom','pTo','sQ','mQ','mFrom','mTo','nQ','cQ','eQ','dFrom','dTo'];
document.addEventListener('input',e=>{const id=e.target.id;if(['eQty','eCpu','eVal'].includes(id))return stockEditInput(id);
  if(FILTER_IDS.includes(id)){if(id==='dFrom'||id==='dTo')$('#dRange').value='custom';clearTimeout(fT);fT=setTimeout(refreshBack,e.target.type==='search'?180:0)}});
document.addEventListener('change',async e=>{const t=e.target,id=t.id;
  if(id==='dRange'){if(t.value!=='custom')setRange(t.value);refreshBack()}
  else if(['oSt','oPay','sCat','sSt','sInact','mType','nSt','cSize','cSort','cAct','dBasis','dBestBy','eType'].includes(id))refreshBack();
  else if(id==='oQ'&&t.value.trim())loadAllPriv().then(refreshBack);
  else if(id==='logoFile'){const f=t.files?.[0];t.value='';if(!f)return;try{logoDraft=await compressLogo(f);logoPrev()}catch(x){toast('ใช้รูปนี้เป็นโลโก้ไม่ได้ ลองรูปที่เล็กลง')}}});
setInterval(()=>{if(view()==='shop')renderShop();else if(sub==='settings')refreshBack()},30000);

/* ---------- embedded in the owner site ---------- */
(async()=>{try{const em=await claude.use('embed');if(!em)return;
  const apply=i=>{if(i&&typeof i==='object'&&['backoffice','shop'].includes(i.view)){embedded=true;forced=i.view==='backoffice'?'back':'shop';render()}};
  apply(await em.input?.());em.onInput?.(apply);em.fit?.(true)}catch(e){}})();
/* ---------- data ---------- */
render();
const loadTimer=setTimeout(()=>{if(!ready)$('#status').textContent='ยังเชื่อมต่อข้อมูลไม่ได้ กำลังลองใหม่…'},10000);
(async()=>{
  [db,user]=await Promise.all([claude.use('db'),claude.use('user')]);
  if(!db){clearTimeout(loadTimer);$('#status').textContent='เชื่อมต่อระบบไม่ได้ กรุณาลองเปิดหน้านี้ใหม่';return}
  uid=(await user?.id?.())||null;canEdit=!!(await user?.canEdit?.());
  const need=['settings','stockcp','ingredients','menus','fillings','sizes','spices','orders','movements'];if(canEdit)need.push('expenses');
  const fresh=new Set();
  const markFresh=(k,snap)=>{if(!snap.metadata.fromCache)fresh.add(k);if(!ready&&need.every(x=>fresh.has(x))){ready=true;clearTimeout(loadTimer);if(canEdit)setTimeout(()=>maybeCheckpoint(),0)}
    $('#status').textContent=ready?(S.settings?'':'ยังไม่มีข้อมูลร้านในระบบ'):'กำลังโหลด…';rerender()};
  const fail=e=>{$('#status').textContent='โหลดข้อมูลไม่ได้ ('+e.code+')'};
  db.doc('config/settings').onSnapshot(s=>{S.settings=s.exists?s.data():null;markFresh('settings',s)},fail);
  const map={ingredients:'ingredients',menus:'menus',fillings:'fillings',sizes:'sizes',spices:'spices',orders:'queue'};if(canEdit)map.expenses='expenses';
  const cutoff=Date.now()-2*864e5;
  let mvUnsub=null,cpAt=null;
  const subMv=at=>{mvUnsub&&mvUnsub();let mq=db.collection('movements');if(!canEdit&&at)mq=mq.where('created_at','>',at);
    mvUnsub=mq.onSnapshot(q=>{const m={};q.docs.forEach(d=>m[d.id]=d.data());S.movements=m;markFresh('movements',q);if(canEdit)maybeCheckpoint()},fail)};
  let cpDone=false;
  var maybeCheckpoint=()=>{if(cpDone||!ready||!canEdit)return;const cp=S.stockcp;if(cp&&Date.now()-(+cp.at||0)<6*3600e3){cpDone=true;return}
    cpDone=true;const at=Date.now()-60e3;const stock=stockFrom(S.ingredients,Object.values(S.movements).filter(mv=>(+mv.created_at||0)<=at));
    for(const k in stock)stock[k]=r2(stock[k]);db.doc('config/stock_cp').set({at,stock}).catch(()=>{cpDone=false})};
  db.doc('config/stock_cp').onSnapshot(s=>{S.stockcp=s.exists?s.data():null;markFresh('stockcp',s);
    if(!canEdit){const at=+(S.stockcp&&S.stockcp.at)||0;if(at!==cpAt){cpAt=at;subMv(at)}}},fail);
  if(canEdit)subMv(0);
  for(const[k,c] of Object.entries(map))(k==='orders'&&!canEdit?db.collection(c).where('created_at','>=',cutoff):db.collection(c)).onSnapshot(q=>{const m={};q.docs.forEach(d=>m[d.id]=d.data());S[k]=m;if(k==='orders'&&canEdit&&!q.metadata.fromCache)checkNewOrders(m);if(k==='orders'&&!q.metadata.fromCache)chatWatch(m);markFresh(k,q)},fail);
  if(uid){
    db.collection('customers/'+uid+'/orders').onSnapshot(q=>{const m={};q.docs.forEach(d=>m[d.id]=d.data());S.mine=m;rerender()},()=>{});
  }
})();
}
