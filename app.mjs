const $=id=>document.getElementById(id);
const pages={overview:"Overview",spending:"Spending",credit:"Credit health",accounts:"Accounts",transfers:"Transfers",settings:"Settings"};
const ranges=["Accounts!A1:G1000","Spending!A1:D500","Deadlines!A1:F500","Transfers!A1:D500","Settings!A1:B100"];
let state=null, mode="none", token=null, client=null, expiry=0, page="overview", month="", masked=false, busy=false, session=0;
const readSetting=k=>{try{return localStorage.getItem(k)||""}catch{return ""}};
const saveSetting=(k,v)=>{try{localStorage.setItem(k,v)}catch{}};
// OAuth client IDs are public identifiers, never secrets.
const PUBLIC_CLIENT_ID="828978842767-490tv5kfam9qgmodvlan8f27gmog6vdn.apps.googleusercontent.com";
$("client").value=PUBLIC_CLIENT_ID;
$("client").hidden=true;
$("client").required=false;
document.querySelector('label[for="client"]').hidden=true;
$("sheet").hidden=true;
$("sheet").required=false;
document.querySelector('label[for="sheet"]').hidden=true;
$("connect-form").noValidate=true;
$("connect").textContent="Continue with Google";
// Remember the private bookmark on this device; never put a private Sheet ID in source.
const savedSheet=new URLSearchParams(location.hash.slice(1)).get("sheet")||readSetting("moneyspace.sheet");
$("sheet").value=/^[\w-]{20,}$/.test(savedSheet)?savedSheet:"";
if($("sheet").value){
  saveSetting("moneyspace.sheet",$("sheet").value);
  history.replaceState(null,"",location.pathname+location.search);
}
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const number=v=>v===undefined||v===null||v===""||!Number.isFinite(Number(v))?null:Number(v);
const sum=a=>a.reduce((s,v)=>s+(v??0),0);
const money=v=>v===null||v===undefined?"Unknown":masked?"••••":new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(v);
const pct=v=>v===null?"Unknown":masked?"•••":v.toFixed(1)+"%";
const rows=(data,headers)=>{if(!Array.isArray(data)||!headers.every((h,i)=>data[0]?.[i]===h))throw Error("Sheet structure differs from the required headers. Check Settings.");return data.slice(1).filter(r=>r[0]!==undefined&&String(r[0]).trim())};
function decode(v){
return {
accounts:rows(v[0],["Account","Institution","Type","Balance USD","Credit limit USD","Snapshot","Source"]).map(r=>({name:r[0],bank:r[1],type:r[2],balance:number(r[3]),limit:number(r[4]),date:r[5],source:r[6]})),
spending:rows(v[1],["Month","Category","Net USD","Source"]).map(r=>({month:r[0],name:r[1],amount:number(r[2]),source:r[3]})),
deadlines:rows(v[2],["Account","Due date","Statement USD","Minimum USD","Status","Notes"]).map(r=>({name:r[0],date:r[1]||"",balance:number(r[2]),minimum:number(r[3]),status:r[4],notes:r[5]})),
transfers:rows(v[3],["Date","Description","Amount USD","Type"]).map(r=>({date:r[0],name:r[1],amount:number(r[2]),type:r[3]})),
settings:Object.fromEntries(rows(v[4],["Key","Value"]).map(r=>[r[0],r[1]||""]))
}}
const sample=()=>({accounts:[{name:"Example checking",bank:"Sample bank",type:"Bank",balance:12500},{name:"Example savings",bank:"Sample bank",type:"Bank",balance:8000},{name:"Example IRA",bank:"Sample brokerage",type:"Investment",balance:4200},{name:"Example credit card",bank:"Sample issuer",type:"Credit",balance:640,limit:2000},{name:"Manual card",bank:"Sample issuer",type:"Credit",balance:null,limit:5000}],spending:[{month:"2026-12",name:"Housing",amount:1400},{month:"2026-12",name:"Shopping",amount:210},{month:"2026-12",name:"Groceries",amount:160},{month:"2026-12",name:"Wellness",amount:65},{month:"2026-12",name:"Dining",amount:95}],deadlines:[{name:"Example credit card",date:"2026-12-28",balance:420,minimum:25,status:"Verify payment",notes:"Illustration only"}],transfers:[{date:"2026-12-01",name:"Example remittance",amount:200,type:"International transfer"}],settings:{"Data refreshed":"Sample only","Credit score":"Not connected","Coverage":"Illustrative data — not your finances."}});
function status(msg,error=false){$("status").textContent=msg;$("status").classList.toggle("error",error)}
function clearSession(){session++;token=null;expiry=0;state=null;mode="none";$("dashboard").hidden=true;$("dashboard").replaceChildren();$("setup").hidden=false;$("logout").hidden=true;$("refresh").disabled=true;month="";busy=false;}
function logout(){const old=token;clearSession();if(old&&window.google?.accounts?.oauth2)google.accounts.oauth2.revoke(old,()=>{});status("Signed out. Financial data cleared from this tab.");}
function parseSheet(v){const m=v.trim().match(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/([\w-]+)(?:\/|$)/);const id=m?m[1]:v.trim();if(!/^[\w-]{20,}$/.test(id))throw Error("Enter a valid Google Sheets URL or ID.");return id}
async function refresh(){
if(mode!=="live"||busy)return;
if(!token||Date.now()>=expiry){clearSession();status("Google authorization expired. Connect again to refresh.");return;}
const current=session;busy=true;$("refresh").disabled=true;status("Reading your private spreadsheet…");
try{const id=parseSheet($("sheet").value);const url=new URL("https://sheets.googleapis.com/v4/spreadsheets/"+encodeURIComponent(id)+"/values:batchGet");ranges.forEach(r=>url.searchParams.append("ranges",r));url.searchParams.set("valueRenderOption","UNFORMATTED_VALUE");
const r=await fetch(url,{headers:{Authorization:"Bearer "+token},cache:"no-store",credentials:"omit"});if(current!==session)return;
if(r.status===401){clearSession();status("Google session expired. Connect again.",true);return}
if(!r.ok)throw Error(r.status===403||r.status===404?"Google cannot read this private spreadsheet. Check that the selected account has access, the Sheets API is enabled, and this account is an OAuth test user.":"Unable to read the spreadsheet ("+r.status+").");
const data=await r.json();if(current!==session)return;const next=decode(data.valueRanges.map(v=>v.values||[]));state=next;$("setup").hidden=true;$("dashboard").hidden=false;$("logout").hidden=false;render();status("Sheet checked "+new Date().toLocaleTimeString()+" · Bank snapshot: "+(state.settings["Data refreshed"]||"Unknown"));
}catch(e){if(current===session)status((state?"Showing previous data. ":"")+e.message,true)}finally{if(current===session){busy=false;$("refresh").disabled=false}}
}
async function discoverSheet(accessToken){
const url=new URL("https://www.googleapis.com/drive/v3/files");
url.searchParams.set("q","trashed = false and mimeType = 'application/vnd.google-apps.spreadsheet' and name = 'money space'");
url.searchParams.set("fields","nextPageToken,files(id,name)");
url.searchParams.set("pageSize","100");
const res=await fetch(url,{headers:{Authorization:"Bearer "+accessToken},cache:"no-store",credentials:"omit"});
if(!res.ok){const detail=await res.json().catch(()=>({}));throw Error("Drive lookup failed ("+res.status+"). "+(detail.error?.message||"Enable Google Drive API or open your private MoneySpace bookmark."));}
const data=await res.json();
if(data.nextPageToken||data.files?.length!==1)throw Error(data.files?.length?"More than one spreadsheet named money space exists. Rename the duplicate and try again.":"No finance spreadsheet found. Sign in with the Google account that owns the sheet or has permission to view it.");
return parseSheet(data.files[0].id);
}
$("connect-form").addEventListener("submit",e=>{
e.preventDefault();
try{
if(!window.google?.accounts?.oauth2)throw Error("Google authorization has not loaded. Refresh the page and retry.");
const existing=$("sheet").value?parseSheet($("sheet").value):"";
clearSession();const current=session;
status("Choose your Google account in the sign-in window.");
client=google.accounts.oauth2.initTokenClient({
client_id:PUBLIC_CLIENT_ID,
scope:"https://www.googleapis.com/auth/spreadsheets.readonly"+(existing?"":" https://www.googleapis.com/auth/drive.metadata.readonly"),
callback:async r=>{
if(current!==session)return;
if(r.error||!r.access_token){status("Google authorization failed: "+(r.error_description||r.error||"No access token"),true);return;}
try{
const id=existing||await discoverSheet(r.access_token);
if(current!==session)return;
$("sheet").value=id;saveSetting("moneyspace.sheet",id);
token=r.access_token;expiry=Date.now()+Math.max(0,Number(r.expires_in||3600)-60)*1000;
mode="live";$("logout").hidden=false;refresh();
}catch(err){if(current===session)status(err.message,true)}
},
error_callback:err=>{if(current===session)status("Google sign-in interrupted: "+(err.type||"popup error")+". Allow pop-ups and try again.",true)}
});
client.requestAccessToken({prompt:"select_account"});
}catch(err){status(err.message,true)}
});
$("demo").addEventListener("click",()=>{clearSession();mode="demo";state=sample();$("setup").hidden=true;$("dashboard").hidden=false;$("logout").hidden=false;render();status("SAMPLE MODE · No real financial information.")});
$("refresh").addEventListener("click",refresh);$("logout").addEventListener("click",logout);$("hide").addEventListener("click",()=>{masked=!masked;$("hide").textContent=masked?"Show amounts":"Hide amounts";$("hide").setAttribute("aria-pressed",String(masked));render()});
$("nav").addEventListener("click",e=>{const b=e.target.closest("button[data-page]");if(!b)return;page=b.dataset.page;document.querySelectorAll("#nav button").forEach(el=>el===b?el.setAttribute("aria-current","page"):el.removeAttribute("aria-current"));$("page-title").textContent=pages[page];render()});
const metric=(label,value)=>'<div class="metric"><div class="label">'+esc(label)+'</div><div class="amount">'+esc(money(value))+'</div></div>';
const panel=(title,body)=>'<section class="panel"><h2>'+esc(title)+'</h2>'+body+'</section>';
const table=(heads,body)=>'<div class="table-wrap"><table><thead><tr>'+heads.map(h=>'<th scope="col">'+esc(h)+'</th>').join("")+'</tr></thead><tbody>'+body.map(r=>'<tr>'+r.map(c=>'<td>'+c+'</td>').join("")+'</tr>').join("")+'</tbody></table></div>';
const note=s=>'<p class="notice">'+esc(s)+'</p>';
const bar=(name,val,max,warning=false,formatted=money(val))=>'<div class="bar-row"><div class="line"><span>'+esc(name)+'</span><strong>'+esc(formatted)+'</strong></div><div class="track '+(warning?"warning":"")+'"><progress aria-label="'+esc(name)+'" value="'+(masked?0:Math.max(0,Math.min(max,val||0)))+'" max="'+Math.max(1,max)+'"></progress></div></div>';
function deadlineList(){return state.deadlines.length?state.deadlines.map(d=>'<div class="task"><strong>'+esc(d.name)+'</strong><small>'+esc(d.date||"Due date unknown")+' · Statement '+esc(money(d.balance))+' · Minimum '+esc(money(d.minimum))+'</small><span class="tag '+(!d.date||d.status==="Verify payment"?"warn":"")+'">'+esc(d.status)+'</span><small>'+esc(masked?"":d.notes)+'</small></div>').join(""):note("No deadlines recorded; check issuers.")}
function render(){if(!state)return;const accounts=state.accounts,bank=sum(accounts.filter(a=>a.type==="Bank").map(a=>a.balance)),invest=sum(accounts.filter(a=>a.type==="Investment").map(a=>a.balance)),debt=sum(accounts.filter(a=>a.type==="Credit").map(a=>a.balance));const missing=accounts.filter(a=>a.balance===null).length;
const months=[...new Set(state.spending.map(r=>String(r.month)))].sort().reverse();if(!months.includes(month))month=months[0]||"";
const spend=state.spending.filter(r=>r.month===month),total=sum(spend.map(r=>r.amount)),categoryMap=new Map();spend.forEach(r=>categoryMap.set(r.name,(categoryMap.get(r.name)||0)+(r.amount??0)));const categories=[...categoryMap].sort((a,b)=>b[1]-a[1]);
const monthSelect='<div class="filter"><label for="month">Month</label><select id="month">'+months.map(m=>'<option '+(m===month?"selected":"")+'>'+esc(m)+'</option>').join("")+'</select></div>';
const bars=categories.length?categories.map(([n,v])=>bar(n,v,Math.max(1,...categories.map(c=>c[1])))).join(""):note("No expenses recorded for this month.");
let out="";
if(page==="overview"){out='<section class="hero"><div><div class="label">Tracked net worth</div><div class="amount">'+esc(money(bank+invest-debt))+'</div><small>'+esc(missing?missing+" account balance(s) missing. This is a partial total.":"Known account balances only.")+'</small></div><small>'+esc(state.settings["Coverage"]||"Coverage not provided")+'</small></section><div class="metric-grid">'+metric("Cash in banks",bank)+metric("Investments",invest)+metric("Known card balances",debt)+metric((month||"Monthly")+" expenses",total)+'</div><div class="split">'+panel("Where your money goes",monthSelect+bars)+panel("Payment watch",deadlineList())+'</div>'}
if(page==="spending"){out=panel("Monthly spending",monthSelect+'<div class="metric-grid">'+metric("Recorded expenses",total)+metric("Excluding housing",total-(categoryMap.get("Housing")||0))+'</div>'+bars+note("Category totals from your spreadsheet. Card repayments and transfers belong in Transfers; missing card purchases may understate expenses."))+ '<div class="section">'+panel("Category records",table(["Category","Amount","Source"],spend.map(r=>[esc(r.name),esc(money(r.amount)),esc(r.source)])))+'</div>'}
if(page==="accounts"){out=panel("Your accounts",table(["Account","Type","Balance","Credit limit","Snapshot"],accounts.map(a=>[esc(a.name)+'<br><span class="muted">'+esc(a.bank)+'</span>',esc(a.type),esc(money(a.balance)),a.type==="Credit"?esc(money(a.limit)):"—",esc(a.date||"Unknown")]))+note("Unknown balances are not treated as confirmed zero. All displayed totals include known balances only."))}
if(page==="credit"){const cards=accounts.filter(a=>a.type==="Credit");out='<div class="split">'+panel("Card utilization",cards.map(a=>{const rate=a.balance!==null&&a.limit>0?100*a.balance/a.limit:null;return '<div class="credit-card"><div class="line"><strong>'+esc(a.name)+'</strong><strong>'+esc(pct(rate))+'</strong></div><p>'+esc(money(a.balance))+' / '+esc(money(a.limit))+'</p>'+(rate===null?'<p>Missing balance or limit.</p>':bar("Current balance / limit",rate,100,rate>=30,pct(rate))+'<p>To reach 30% of this limit based on this snapshot: '+esc(money(Math.max(0,a.balance-.3*a.limit)))+' reduction. Not a credit-score prediction.</p>')+'</div>'}).join(""))+panel("Credit improvement plan",note("Credit score: "+(state.settings["Credit score"]||"Unavailable"))+'<div class="task"><strong>Pay on time, every time</strong><small>Set statement-balance autopay if you can cover it; check issuer due dates.</small></div><div class="task"><strong>Keep reported utilization low</strong><small>Current balances are not necessarily bureau-reported balances. Consider paying before statement closing when practical. Lower balances may help; no guaranteed score change.</small></div><div class="task"><strong>Space out new credit applications</strong><small>Review existing limits and avoid unnecessary hard inquiries.</small></div><div class="task"><strong>Check your credit reports</strong><small>Dispute inaccuracies and keep older no-fee accounts open when sensible.</small></div>')+'</div>'+panel("Payment deadlines",deadlineList())}
if(page==="transfers"){const remittances=state.transfers.filter(r=>r.type==="International transfer");out=panel("Money movements",note("International transfers are tracked separately. Recipient ownership is not confirmed; don't treat remittances as savings or ordinary purchases automatically.")+metric("Recorded international transfers",sum(remittances.map(r=>r.amount)))+table(["Date","Description","Amount","Type"],state.transfers.map(r=>[esc(r.date),esc(r.name),esc(money(r.amount)),esc(r.type)])))}
if(page==="settings"){out=panel("Data and privacy",table(["Setting","Value"],Object.entries(state.settings).map(([k,v])=>[esc(k),esc(v)]))+note("The dashboard checks Google Sheets every 60 seconds while this tab is visible and authorized. Bank-to-sheet sync is separate. No bank access tokens or financial data are stored in GitHub or browser storage."))}
$("dashboard").innerHTML=out;$("month")?.addEventListener("change",e=>{month=e.target.value;render()});
}
setInterval(()=>{if(!document.hidden&&mode==="live")refresh()},60000);document.addEventListener("visibilitychange",()=>{if(!document.hidden&&mode==="live")refresh()});
