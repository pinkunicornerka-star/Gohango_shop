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
  const s=set();$('#shopName').textContent=(s.shop_name||'GOHANGO')+' ข้าวปั้นญี่ปุ่นสไตล์ไทย';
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
  catch(x){toast('ส่งสลิปไม่สำเร็จ ลองแนบใหม่อีกครั้ง')}finally{delete sending[id];renderMine()}}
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
    const pay=awaiting?`<div class="paysec">${payBlock(o)}${o.payment_status==='claimed'?`<div class="waitbox"><span class="spin" aria-hidden="true"></span>ส่งสลิปแล้ว รอร้านตรวจสอบ</div>`:`<div class="slip"><label class="slipbtn"><input class="vh" type="file" accept="image/*" data-slip="${esc(o.id)}">${sending[o.id]?'กำลังส่งสลิป…':'📎 แนบสลิปการโอน'}</label><p class="small muted" style="margin:6px 0 0;text-align:center">เลือกรูปแล้วระบบส่งให้ร้านทันที</p></div>`}</div>`:'';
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
     <div class="kbtns" style="margin-top:10px">${chatBtn(o,'customer')}${canCancel?`<button type="button" class="linkbtn" data-ccancel="${esc(o.id)}">${armed==='cx'+o.id?'แตะอีกครั้งเพื่อยืนยันยกเลิก':'สั่งผิด? ยกเลิกออเดอร์'}</button>`:''}</div></div>`}).join('');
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
let sub='kitchen',armed=null;const openRec=new Set();let costOpen=false;
const today=()=>dstr(Date.now());
const monthStart=()=>{const d=new Date();return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-01'};
const SK={
 kitchen:`<div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;align-items:center"><h1 style="font-size:30px;margin:0">ออเดอร์สด</h1><span class="muted" id="kSummary"></span></div>
  <div class="kcols"><div class="kcol"><h2 class="kw">รอชำระเงิน <span id="kwN">0</span></h2><div id="kWait"></div></div><div class="kcol"><h2 class="kp">รอคิว <span id="kpN">0</span></h2><div id="kPending"></div></div><div class="kcol"><h2 class="kc">กำลังทำ <span id="kcN">0</span></h2><div id="kCooking"></div></div><div class="kcol"><h2 class="kr">พร้อมส่ง <span id="krN">0</span></h2><div id="kReady"></div></div></div>`,
 dash:`<div class="kpis" id="aKpi"></div><div class="cols2"><div class="card"><h2>% คงเหลือวัตถุดิบ</h2><div id="aBars"></div></div><div style="display:grid;gap:16px;align-content:start"><div class="card"><h2>ใกล้หมด / หมด</h2><div id="aLow"></div></div><div class="card"><h2>เมนูขายดี 7 วันล่าสุด</h2><div id="aBest"></div></div></div></div>`,
 stock:`<div class="secHead"><h2>สต๊อกวัตถุดิบ</h2><button class="pri" data-new="ingredients">+ เพิ่มวัตถุดิบ</button></div><p class="small muted">ยอดคงเหลือ = สต๊อกตั้งต้น + ประวัติเข้า/ออกทั้งหมด ไม่แก้ยอดตรง ๆ ใช้ปุ่มรับเข้า ของเสีย หรือนับสต๊อก</p><div class="card scroll" id="aIng"></div><div class="secHead"><h2>ประวัติสต๊อกเข้า/ออก</h2></div><div class="card scroll" id="aMv"></div>`,
 menu:`<div class="secHead"><h2>เมนู (ตัวข้าวปั้น)</h2><button class="pri" data-new="menus">+ เพิ่มเมนู</button></div><div class="card scroll" id="aMenus"></div>
  <div class="secHead"><h2>ไส้</h2><button class="pri" data-new="fillings">+ เพิ่มไส้</button></div><div class="card scroll" id="aFill"></div>
  <div class="cols2" style="margin-top:6px"><div><div class="secHead"><h2>ขนาด</h2><button class="pri" data-new="sizes">+ เพิ่มขนาด</button></div><div class="card scroll" id="aSizes"></div></div><div><div class="secHead"><h2>ระดับความเผ็ด</h2><button class="pri" data-new="spices">+ เพิ่มระดับ</button></div><div class="card scroll" id="aSpice"></div></div></div>
  <div class="secHead"><h2>ราคา · ต้นทุน · กำไร ต่อชิ้น</h2><button type="button" id="costToggle">แสดงตาราง</button></div><div class="card scroll" id="aCost" hidden></div>`,
 orders:`<div class="filters"><label>ค้นหา<input type="search" id="oQ" placeholder="เลขออเดอร์ ชื่อ เบอร์ เมนู"></label><label>วันที่<input type="date" id="oDate"></label><label>สถานะ<select id="oSt"><option value="">ทั้งหมด</option>${Object.entries(ST_TH).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}</select></label></div><div class="card scroll" id="aOrders"></div>`,
 money:`<div class="cols2"><div class="card"><h2>สรุปกำไร / ขาดทุน</h2><div class="filters"><label>วันที่เริ่ม<input type="date" id="pFrom"></label><label>วันที่สิ้นสุด<input type="date" id="pTo"></label></div><div id="aPnl"></div></div>
  <div class="card"><h2>บันทึกค่าใช้จ่ายร้าน</h2><form id="exForm" style="display:grid;gap:10px"><div class="fgrid"><label>วันที่<input type="date" id="exDate" required></label><label>หมวด<input id="exCat" list="exCats" required placeholder="ค่าเช่า"></label><label>จำนวนเงิน (บาท)<input id="exAmt" type="number" min="0" step="0.01" required></label><label>คงที่/ผันแปร<select id="exType"><option>คงที่</option><option>ผันแปร</option></select></label></div><label>รายละเอียด<input id="exDesc"></label><button class="pri">บันทึกค่าใช้จ่าย</button></form><datalist id="exCats"><option>ค่าเช่า<option>ค่าแรง<option>ค่าน้ำ/ไฟ<option>ค่าแก๊ส<option>ค่าส่ง<option>การตลาด<option>อื่น ๆ</datalist></div></div>
  <div class="secHead"><h2>รายการค่าใช้จ่าย</h2></div><div class="card scroll" id="aEx"></div>`,
 settings:`<div class="secHead"><h2>เวลาเปิด-ปิดรับออเดอร์</h2></div><div class="card" id="aHours"></div><div class="secHead"><h2>ตั้งค่าระบบ</h2><button class="pri" id="editSet">แก้ไขค่าตั้ง</button></div><div class="card scroll" id="aSet"></div>`
};
function openSub(s){sub=s;document.querySelectorAll('#subnav button').forEach(b=>b.classList.toggle('on',b.dataset.sub===s));$('#adminBody').innerHTML=SK[s];
  if(s==='orders')$('#oDate').value=today();
  if(s==='money'){$('#pFrom').value=monthStart();$('#pTo').value=today();$('#exDate').value=today()}
  refreshBack()}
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
function refreshBack(){
  if(!$('#adminBody').firstChild)return openSub(sub);
  if(sub==='kitchen')return renderKitchen();
  const st=stockMap();const ings=list('ingredients');
  if(sub==='dash'){
    const t=today();const done=salesIn(t,t);const allT=salesIn(t,t,['pending','cooking','ready','completed']);
    const sales=done.reduce((a,o)=>a+(+o.total||0),0),gp=done.reduce((a,o)=>a+(+o.subtotal||0)-(+o.cost||0),0);
    const unpaid=list('orders').filter(o=>o.status==='awaiting_payment').length;
    const low=ings.filter(i=>yes(i.active)&&(st[i.id]??0)<=(+i.min_stock||0));
    $('#aKpi').innerHTML=[['ยอดขายวันนี้ (จัดส่งแล้ว)',baht(sales),1],['กำไรขั้นต้นวันนี้',baht(gp)],['ออเดอร์ที่รอ (รอคิว+กำลังทำ)',queueNow(),1],['ออเดอร์รอชำระเงิน',unpaid,unpaid],['วัตถุดิบใกล้หมด/หมด',low.length+' รายการ',low.length]].map(([l,v,h])=>`<div class="kpi${h?' hot':''}"><span>${l}</span><b>${esc(v)}</b></div>`).join('');
    $('#aBars').innerHTML=ings.filter(i=>yes(i.active)).map(i=>{const c=st[i.id]??0,p=+i.par_stock>0?c/i.par_stock:0;const[,cl]=stockState(i,c);return `<div class="bar" title="${esc(fmt(c))} / ${esc(fmt(i.par_stock))} ${esc(i.usage_unit)}"><span>${esc(i.name)}</span><span class="tr"><span class="fl ${cl==='p-bad'?'b':cl==='p-warn'?'w':''}" style="width:${Math.max(0,Math.min(100,p*100))}%"></span></span><span class="num">${fmt(p*100,0)}%</span></div>`}).join('');
    $('#aLow').innerHTML=low.length?low.map(i=>{const[l,c]=stockState(i,st[i.id]??0);return `<div style="display:flex;justify-content:space-between;gap:8px;padding:6px 0;border-bottom:1px solid var(--line)"><span>${esc(i.name)} <span class="small muted">เหลือ ${fmt(st[i.id])} ${esc(i.usage_unit)}</span></span><span class="pill ${c}">${l}</span></div>`}).join(''):'<p class="muted">วัตถุดิบทุกตัวอยู่ในระดับปกติ</p>';
    const from=dstr(Date.now()-6*864e5);const agg={};salesIn(from,t,['pending','cooking','ready','completed']).forEach(o=>(o.items||[]).forEach(it=>{const k=S.menus[it.menu_id]?.name_th||it.menu_id;agg[k]=(agg[k]||0)+(+it.qty||0)}));
    const best=Object.entries(agg).sort((a,b)=>b[1]-a[1]);const mx=best[0]?.[1]||1;
    $('#aBest').innerHTML=best.length?best.map(([k,v])=>`<div class="bar"><span>${esc(k)}</span><span class="tr"><span class="fl" style="width:${v/mx*100}%;background:var(--chili)"></span></span><span class="num">${v} ชิ้น</span></div>`).join(''):'<p class="muted">ยังไม่มียอดขาย</p>';
  }
  if(sub==='stock'){
    $('#aIng').innerHTML=`<table><thead><tr><th>รหัส</th><th>วัตถุดิบ</th><th class="num">ต้นทุน/หน่วย</th><th class="num">คงเหลือ</th><th class="num">ขั้นต่ำ / เต็ม</th><th class="num">%</th><th>สถานะ</th><th class="num">มูลค่า</th><th></th></tr></thead><tbody>${ings.map(i=>{const c=st[i.id]??0;const[l,cl]=stockState(i,c);return `<tr${yes(i.active)?'':' class="muted"'}><td>${esc(i.id)}</td><td>${esc(i.name)}<div class="small muted">${esc(i.category||'')} · ${esc(i.supplier||'')}${yes(i.active)?'':' · ปิดใช้งาน'}</div></td><td class="num">${fmt(cpu(i),3)}/${esc(i.usage_unit)}</td><td class="num"><b>${fmt(c)}</b> ${esc(i.usage_unit)}</td><td class="num">${fmt(i.min_stock)} / ${fmt(i.par_stock)}</td><td class="num">${+i.par_stock>0?fmt(c/i.par_stock*100,0):'–'}%</td><td><span class="pill ${cl}">${l}</span></td><td class="num">${baht(Math.max(0,c)*cpu(i))}</td><td><div class="acts"><button data-mv="IN" data-i="${esc(i.id)}">รับเข้า</button><button data-mv="WASTE" data-i="${esc(i.id)}">ของเสีย</button><button data-mv="ADJUST" data-i="${esc(i.id)}">นับสต๊อก</button><button data-edit="ingredients" data-id="${esc(i.id)}">แก้ไข</button></div></td></tr>`}).join('')}</tbody></table>`;
    const rows=[];Object.values(S.movements).forEach(m=>(m.lines||[]).forEach(l=>rows.push({...l,t:m.created_at,type:m.type,ref:m.ref_id,note:m.note})));rows.sort((a,b)=>b.t-a.t);
    $('#aMv').innerHTML=rows.length?`<table><thead><tr><th>วันเวลา</th><th>ประเภท</th><th>วัตถุดิบ</th><th class="num">จำนวน</th><th class="num">มูลค่า</th><th>อ้างอิง</th><th>หมายเหตุ</th></tr></thead><tbody>${rows.slice(0,200).map(r=>`<tr><td class="small">${dstr(r.t)} ${tstr(r.t)}</td><td><span class="pill ${r.qty_change<0?'p-bad':'p-ok'}">${esc(MV_TH[r.type]||r.type)}</span></td><td>${esc(iname(r.ingredient_id))}</td><td class="num">${r.qty_change>0?'+':''}${fmt(r.qty_change)} ${esc(S.ingredients[r.ingredient_id]?.usage_unit||'')}</td><td class="num">${baht(r.qty_change*r.unit_cost)}</td><td>${esc(r.ref||'')}</td><td class="small">${esc(r.note||'')}</td></tr>`).join('')}</tbody></table>${rows.length>200?'<p class="small muted">แสดง 200 รายการล่าสุด</p>':''}`:'<p class="muted">ยังไม่มีการเคลื่อนไหวสต๊อก</p>';
  }
  if(sub==='menu'){
    const sp0=list('spices').find(s=>+s.level===0)?.id||list('spices')[0]?.id;
    const recBtn=k=>`<button type="button" data-rec="${esc(k)}" aria-expanded="${openRec.has(k)}">${openRec.has(k)?'ซ่อนสูตร':'ดูสูตร'}</button>`;
    const recBox=(x,kind)=>`<div class="recgrid">${list('sizes').map(z=>{const r=recipeFor(x,kind,z);const c=r.rows.reduce((a,q)=>a+q.qty*cpu(S.ingredients[q.ingredient_id]),0);return `<div class="recbox"><h4>${esc(z.name_th)} <span class="small muted">ต้นทุนส่วนนี้ ${baht(c)}</span></h4>${r.rows.length?`<ul>${r.rows.map(q=>`<li><span>${esc(iname(q.ingredient_id))}</span><b>${fmt(q.qty,3)} ${esc(S.ingredients[q.ingredient_id]?.usage_unit||'')}</b></li>`).join('')}</ul>`:'<p class="small muted">ยังไม่มีสูตร</p>'}${r.calc?'<p class="small muted">คำนวณจากตัวคูณ</p>':''}</div>`}).join('')}</div>`;
    const mPills=m=>{const f=(m.fillings||[])[0];if(!f)return '<span class="pill p-bad">ยังไม่ได้เลือกไส้</span>';return list('sizes').filter(z=>yes(z.active)).map(z=>{const it={menu_id:m.id,filling_id:f,size_id:z.id,spice_id:sp0};const p=price(it),c=cost(it),g=p-c;return `<span class="pill ${g<0?'p-bad':(p>0&&g/p<.3)?'p-warn':'p-ok'}" title="ราคา ${baht(p)} ต้นทุน ${baht(c)}">${esc(z.name_th)} ${baht(g)}</span>`}).join(' ')};
    $('#aMenus').innerHTML=`<table class="mtab"><thead><tr><th>เมนู</th><th class="num">ราคาฐาน</th><th>กำไร/ชิ้น</th><th>สถานะ</th><th></th></tr></thead><tbody>${list('menus').map(m=>{const k='menus:'+m.id;return `<tr><td><b>${esc(m.name_th)}</b><div class="small muted">${(m.fillings||[]).map(f=>esc(S.fillings[f]?.name_th||f)).join(', ')||'ยังไม่ได้เลือกไส้'} · ${m.spicy_allowed==='N'?'ไม่มีระดับเผ็ด':'มีระดับเผ็ด'}</div></td><td class="num">${baht(m.base_price)}</td><td class="small">${mPills(m)}</td><td>${yn(m.active)}</td><td><div class="acts">${recBtn(k)}<button data-edit="menus" data-id="${esc(m.id)}">แก้ไข</button></div></td></tr>${openRec.has(k)?`<tr class="recrow"><td colspan="5">${recBox(m,'menus')}</td></tr>`:''}`}).join('')}</tbody></table>`;
    $('#aFill').innerHTML=`<table class="mtab"><thead><tr><th>ไส้</th><th class="num">ราคาบวก</th><th>ปรับเผ็ด</th><th>สถานะ</th><th></th></tr></thead><tbody>${list('fillings').map(f=>{const k='fillings:'+f.id;return `<tr><td><b>${esc(f.name_th)}</b></td><td class="num">${+f.add_price?baht(f.add_price):'–'}</td><td class="small">${yes(f.spicy_allowed)?'ได้':'ไม่ได้'}</td><td>${yn(f.active)}</td><td><div class="acts">${recBtn(k)}<button data-edit="fillings" data-id="${esc(f.id)}">แก้ไข</button></div></td></tr>${openRec.has(k)?`<tr class="recrow"><td colspan="5">${recBox(f,'fillings')}</td></tr>`:''}`}).join('')}</tbody></table>`;
    $('#aSizes').innerHTML=`<table class="mtab"><thead><tr><th>ขนาด</th><th class="num">ราคาบวก</th><th>สถานะ</th><th></th></tr></thead><tbody>${list('sizes').map(z=>`<tr><td><b>${esc(z.name_th)}</b><div class="small muted">${esc(z.description||'')}</div></td><td class="num">${+z.add_price?baht(z.add_price):'–'}</td><td>${yn(z.active)}</td><td><div class="acts"><button data-edit="sizes" data-id="${esc(z.id)}">แก้ไข</button></div></td></tr>`).join('')}</tbody></table>`;
    $('#aSpice').innerHTML=`<table class="mtab"><thead><tr><th>ระดับ</th><th class="num">ราคาบวก</th><th>สถานะ</th><th></th></tr></thead><tbody>${list('spices').map(s=>{const k='spices:'+s.id;return `<tr><td><b>${esc(s.name_th)}</b></td><td class="num">${+s.add_price?baht(s.add_price):'–'}</td><td>${yn(s.active)}</td><td><div class="acts">${(s.recipe||[]).length?recBtn(k):''}<button data-edit="spices" data-id="${esc(s.id)}">แก้ไข</button></div></td></tr>${openRec.has(k)?`<tr class="recrow"><td colspan="4"><div class="recbox small">${recipeTxt(s.recipe)}</div></td></tr>`:''}`}).join('')}</tbody></table>`;
    $('#costToggle').textContent=costOpen?'ซ่อนตาราง':'แสดงตาราง';$('#costToggle').setAttribute('aria-expanded',String(costOpen));
    if(!costOpen){$('#aCost').hidden=true;$('#aCost').innerHTML=''}else{const rows=[];$('#aCost').hidden=false;
    list('menus').forEach(m=>(m.fillings||[]).forEach(f=>list('sizes').forEach(z=>{const it={menu_id:m.id,filling_id:f,size_id:z.id,spice_id:sp0};const p=price(it),c=cost(it);rows.push(`<tr><td>${esc(label(it))}${(m.fillings||[]).length===1?'':' · '+esc(S.fillings[f]?.name_th||f)}</td><td class="num">${baht(p)}</td><td class="num">${baht(c)}</td><td class="num">${baht(p-c)}</td><td class="num"><span class="pill ${p-c<0?'p-bad':(p>0&&(p-c)/p<.3)?'p-warn':'p-ok'}">${p>0?fmt((p-c)/p*100,1):'–'}%</span></td></tr>`)})));
    $('#aCost').innerHTML=`<table><thead><tr><th>สินค้า</th><th class="num">ราคาขาย</th><th class="num">ต้นทุนวัตถุดิบ</th><th class="num">กำไรขั้นต้น</th><th class="num">% กำไร</th></tr></thead><tbody>${rows.join('')}</tbody></table>`}
  }
  if(sub==='orders'){
    const d=$('#oDate').value,s=$('#oSt').value,qq=($('#oQ')?.value||'').trim().toLowerCase();let os=list('orders').filter(o=>(!d||dstr(o.created_at)===d)&&(!s||o.status===s)).sort((a,b)=>b.created_at-a.created_at);
    if(qq){os.forEach(needPriv);os=os.filter(o=>[o.id,pv(o).customer_name,pv(o).phone,pv(o).address,...(o.items||[]).map(i=>i.label)].join(' ').toLowerCase().includes(qq))}
    os.slice(0,60).forEach(needPriv);
    const fld=(lab,val,extra='')=>`<div class="hf"><span class="hl">${lab}</span><span class="hv${extra}">${val}</span></div>`;
    $('#aOrders').innerHTML=os.length?`<p class="small muted" style="margin:0 0 8px">${os.length} ออเดอร์</p>`+os.map(o=>{const p=pv(o),loaded=o.id in priv;const ph=String(p.phone||'');
      return `<div class="hcard">
       <div class="hcol"><div class="hid">${esc(o.id)}</div><div class="small muted">${dstr(o.created_at)} · ${tstr(o.created_at)} น.</div>
        <div style="margin-top:6px"><span class="pill ${o.status==='cancelled'?'p-bad':o.status==='completed'?'p-ok':'p-warn'}">${esc(ST_TH[o.status]||o.status)}</span>${o.cancelled_by==='customer'?'<div class="small muted">ลูกค้ายกเลิกเอง</div>':''}</div></div>
       <div class="hcol"><div class="htitle">ลูกค้า</div>${!loaded?'<div class="small muted">กำลังโหลด…</div>':
         fld('ชื่อ',esc(p.customer_name||'-'))+fld('เบอร์โทร',ph?`<a href="tel:${esc(ph.replace(/[^0-9+]/g,''))}">${esc(ph)}</a>`:'-')+fld('ที่อยู่',esc(p.address||'ไม่ได้ระบุ'),p.address?'':' muted')+(p.note?fld('หมายเหตุ',esc(p.note)):'')}</div>
       <div class="hcol"><div class="htitle">รายการ</div><div class="small">${(o.items||[]).map(i=>esc(i.label)+' × '+esc(i.qty)).join('<br>')}</div>${+o.delivery_fee?`<div class="small muted">ค่าส่ง ${baht(o.delivery_fee)}</div>`:''}</div>
       <div class="hcol"><div class="htitle">ยอดเงิน</div>${fld('ยอดรวม','<b>'+baht(o.total)+'</b>')}${fld('ต้นทุน',baht(o.cost))}${fld('กำไร',baht((+o.subtotal||0)-(+o.cost||0)))}
        <div style="margin-top:6px"><span class="pill ${PAY_CL[o.payment_status]||'p-warn'}">${esc(PAY_TH[o.payment_status]||o.payment_status)}</span></div>
        <div class="acts" style="margin-top:6px">${slipHtml(o,true)}${chatBtn(o,'shop')}${o.payment_status==='claimed'?`<button data-paid="${esc(o.id)}">ตรวจยอดแล้ว</button>`:''}</div></div>
      </div>`}).join(''):'<p class="muted">ไม่มีออเดอร์ตามเงื่อนไขนี้</p>';
  }
  if(sub==='money'){
    const f=$('#pFrom').value||'0000',t=$('#pTo').value||'9999';const os=salesIn(f,t);
    const pcs=os.reduce((a,o)=>a+(o.items||[]).reduce((b,i)=>b+(+i.qty||0),0),0);
    const sales=os.reduce((a,o)=>a+(+o.subtotal||0),0),cogs=os.reduce((a,o)=>a+(+o.cost||0),0),gp=sales-cogs;
    let waste=0,shortV=0;Object.values(S.movements).forEach(m=>{if(dstr(m.created_at)<f||dstr(m.created_at)>t)return;(m.lines||[]).forEach(l=>{const v=-(+l.qty_change||0)*(+l.unit_cost||0);if(m.type==='WASTE')waste+=v;if(m.type==='ADJUST')shortV+=v})});
    const exp=list('expenses').filter(e=>e.date>=f&&e.date<=t).reduce((a,e)=>a+(+e.amount||0),0);
    const dinc=os.reduce((a,o)=>a+(+o.delivery_fee||0),0);const net=gp+dinc-waste-shortV-exp,avg=pcs?gp/pcs:0;const be=net<0&&avg>0?Math.ceil(-net/avg):0;
    const stockVal=ings.reduce((a,i)=>a+Math.max(0,st[i.id]??0)*cpu(i),0);
    const R=[['จำนวนออเดอร์ที่จัดส่งแล้ว',os.length+' ออเดอร์'],['จำนวนชิ้นที่ขาย',pcs+' ชิ้น'],['ยอดขาย',baht(sales)],['ต้นทุนวัตถุดิบที่ขาย (COGS)',baht(cogs)],['กำไรขั้นต้น',baht(gp)],['% กำไรขั้นต้น',sales?fmt(gp/sales*100,1)+'%':'–'],['รายได้ค่าส่ง',baht(dinc)],['ของเสีย/ทิ้ง',baht(waste)],['สต๊อกขาดจากการนับ',baht(shortV)],['ค่าใช้จ่ายร้าน',baht(exp)]];
    $('#aPnl').innerHTML=`<table class="pnl"><tbody>${R.map(([a,b])=>`<tr><td>${a}</td><td>${b}</td></tr>`).join('')}<tr class="sum"><td>กำไร (ขาดทุน) สุทธิ</td><td style="color:${net<0?'var(--chili)':'var(--ok)'}">${baht(net)}</td></tr><tr><td>ผลลัพธ์</td><td><span class="pill ${net<0?'p-bad':'p-ok'}">${net<0?'ขาดทุน':'กำไร'}</span></td></tr><tr><td>กำไรขั้นต้นเฉลี่ยต่อชิ้น</td><td>${baht(avg)}</td></tr><tr><td>ต้องขายอีกกี่ชิ้นถึงคุ้มทุน</td><td>${net<0?(avg>0?fmt(be,0)+' ชิ้น':'ยังคำนวณไม่ได้ (ยังไม่มียอดขาย)'):'คุ้มทุนแล้ว'}</td></tr><tr><td>มูลค่าสต๊อกคงเหลือทั้งหมด</td><td>${baht(stockVal)}</td></tr></tbody></table><p class="small muted">นับเฉพาะออเดอร์สถานะ "จัดส่งแล้ว" ในช่วงวันที่เลือก</p>`;
    const ex=list('expenses').sort((a,b)=>String(b.date).localeCompare(a.date));
    $('#aEx').innerHTML=ex.length?`<table><thead><tr><th>วันที่</th><th>หมวด</th><th>รายละเอียด</th><th>ประเภท</th><th class="num">จำนวนเงิน</th><th></th></tr></thead><tbody>${ex.map(e=>`<tr><td>${esc(e.date)}</td><td>${esc(e.category)}</td><td>${esc(e.description||'')}</td><td>${esc(e.type||'')}</td><td class="num">${baht(e.amount)}</td><td><button data-delex="${esc(e.id)}">${armed==='ex'+e.id?'ยืนยันลบ':'ลบ'}</button></td></tr>`).join('')}</tbody></table>`:'<p class="muted">ยังไม่มีค่าใช้จ่าย</p>';
  }
  if(sub==='settings'){
    const s=set();const rows=[['ชื่อร้าน',s.shop_name],['ข้อความเสียงเมื่อมีออเดอร์ใหม่',s.alert_text||'รับลูกค้าเร็ว'],['ข้อความเสียงเมื่อลูกค้าทักแชท',s.chat_alert_text||'ลูกค้าทักแชทมา'],['รูปแบบ QR ชำระเงิน',s.pay_mode==='generated'?'สร้าง QR พร้อมยอดเงินอัตโนมัติ':'ใช้รูปโปสเตอร์ QR ของร้าน'],['เลขพร้อมเพย์รับเงิน',s.promptpay_id||'ยังไม่ได้ตั้ง'],['ชื่อบัญชีที่แสดงใต้ QR',s.promptpay_name||'-'],['เวลารอขั้นต่ำเมื่อไม่มีคิว',s.base_wait_min+' นาที'],['เวลารอสูงสุดเมื่อไม่มีคิว',s.base_wait_max+' นาที'],['เวลาบวกเพิ่มต่อ 1 คิว',s.per_queue_minutes+' นาที'],['สถานะที่นับเป็นคิว',qStatuses().map(x=>ST_TH[x]).join(', ')],['ตัดสต๊อกเมื่อ',s.stock_deduct_trigger==='on_order_completed'?'ทำออเดอร์เสร็จ':'ลูกค้ากดยืนยันการสั่งซื้อ'],['ยกเลิกแล้วคืนวัตถุดิบ',yes(s.restore_stock_on_cancel)?'ใช่':'ไม่'],['วัตถุดิบไม่พอ ไม่ให้สั่ง',yes(s.block_order_if_insufficient)?'ใช่':'ไม่'],['ค่าส่ง',+s.delivery_fee_flat?baht(s.delivery_fee_flat):'ไม่คิดค่าส่ง'],['คำอธิบายค่าส่ง',s.delivery_note||'-'],['ส่งฟรีเมื่อสั่งครบ',+s.free_delivery_min?baht(s.free_delivery_min):'ไม่มีส่งฟรี'],['VAT',s.vat_rate+'%'],['จำนวนสูงสุดต่อ 1 รายการ',s.max_qty_per_item+' ชิ้น'],['เวลาเปิดรับออเดอร์','ตั้งค่าที่ส่วน "เวลาเปิด-ปิดรับออเดอร์" ด้านล่าง']];
    renderHours();
    $('#aSet').innerHTML=`<table><tbody>${rows.map(([a,b])=>`<tr><td>${a}</td><td><b>${esc(b)}</b></td></tr>`).join('')}</tbody></table>`;
  }
}

/* ---------- edit dialogs ---------- */
const SPEC={
 ingredients:{t:'วัตถุดิบ',p:'I',f:[['name','ชื่อวัตถุดิบ','text'],['category','หมวด','text'],['usage_unit','หน่วยที่ใช้ในสูตร (g, ml, ชิ้น)','text'],['purchase_unit','หน่วยที่ซื้อ','text'],['purchase_size','1 หน่วยซื้อ = กี่หน่วยใช้','num'],['purchase_price','ราคาซื้อต่อหน่วยซื้อ (บาท)','num'],['opening_stock','สต๊อกตั้งต้น (หน่วยใช้)','num','new'],['min_stock','จุดสั่งซื้อ/ขั้นต่ำ','num'],['par_stock','ระดับสต๊อกเต็ม','num'],['supplier','ผู้ขาย','text'],['active','ใช้งาน','bool']]},
 menus:{t:'เมนู',p:'M',f:[['name_th','ชื่อเมนู','text'],['description','คำอธิบาย','text'],['base_price','ราคาฐาน (บาท)','num'],['sort_order','ลำดับแสดง','num'],['allergens','สารก่อภูมิแพ้','text'],['spicy_allowed','ให้ลูกค้าเลือกระดับความเผ็ด','bool'],['active','เปิดขาย','bool']],recipe:'scale',fill:true},
 fillings:{t:'ไส้',p:'F',f:[['name_th','ชื่อไส้','text'],['add_price','ราคาบวกเพิ่ม (บาท)','num'],['spicy_allowed','ปรับความเผ็ดได้','bool'],['active','เปิดขาย','bool']],recipe:'plain'},
 sizes:{t:'ขนาด',p:'Z',f:[['name_th','ชื่อขนาด','text'],['description','คำอธิบาย','text'],['rice_multiplier','ตัวคูณข้าว (เทียบ M)','num'],['filling_multiplier','ตัวคูณไส้ (เทียบ M)','num'],['add_price','ราคาบวก/ลด (บาท)','num'],['sort_order','ลำดับแสดง','num'],['active','เปิดขาย','bool']]},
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
function render(){const v=view();document.body.dataset.v=v;if(v==='back'){const hw=document.querySelector('header .wrap'),st=$('#status');for(const id of ['whoBar','soundBar0']){const e=document.getElementById(id);if(e&&e.parentNode!==hw)hw.insertBefore(e,st)}const sb=document.querySelector('.soundbar');if(sb&&sb.parentNode!==hw)hw.insertBefore(sb,st)}$('#v-shop').hidden=v!=='shop';$('#v-back').hidden=v!=='back';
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
  else if(b.id==='costToggle'){costOpen=!costOpen;refreshBack()}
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
  else if(d.mv)openMove(d.mv,d.i);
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
  try{const id=t.dataset.slip;sending[id]=1;renderMine();pendingSlip[id]=await compressImg(f);await sendSlip(id)}catch(x){toast('เปิดรูปนี้ไม่ได้ ลองถ่ายภาพหน้าจอสลิปแล้วเลือกใหม่')}});
document.addEventListener('input',e=>{if(['oQ','oDate','pFrom','pTo'].includes(e.target.id))refreshBack()});
document.addEventListener('change',e=>{if(e.target.id==='oSt')refreshBack()});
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
