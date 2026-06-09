// ═══════════════════════════════════════════════════
//  FLOWT — Firebase App  |  app.js
//  Type: ES Module (loaded via <script type="module">)
// ═══════════════════════════════════════════════════

import {
  auth, db, provider,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  sendPasswordResetEmail,
  signOut,
  onAuthStateChanged,
  updateProfile,
  doc, collection,
  setDoc, getDoc, addDoc,
  updateDoc, deleteDoc,
  getDocs, query, orderBy,
  serverTimestamp
} from "./firebase-config.js";

/* ── GLOBAL STATE ────────────────────────────────── */
let currentUser   = null;
let transactions  = [];
let budgets       = [];
let recurringTx   = [];
let goals         = [];
let notifications = [];
let userSettings  = { name:"", email:"", currency:"INR" };

let activeView        = "dashboard";
let txFilter          = "all";
let txSearch          = "";
let txSort            = "date-desc";
let txDateFrom        = "";
let txDateTo          = "";
let analyticsPeriod   = "month";
let selectedType      = "income";
let selectedTxIds     = new Set();
let pendingDeleteId   = null;
let pendingDeleteKind = "tx";
let calYear, calMonth;

/* ── HELPERS ─────────────────────────────────────── */
const fmt    = n   => "₹" + Math.abs(n).toLocaleString("en-IN",{minimumFractionDigits:2,maximumFractionDigits:2});
const fmtDate= iso => new Date(iso+"T00:00:00").toLocaleDateString("en-IN",{day:"2-digit",month:"short",year:"numeric"});
const todayISO=()  => new Date().toISOString().split("T")[0];
const esc    = s   => String(s).replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m]));
const uid    = ()  => `id_${Date.now()}_${Math.random().toString(36).slice(2,7)}`;

/* ── FIRESTORE PATHS ─────────────────────────────── */
const userDocRef  = ()              => doc(db,"users",currentUser.uid);
const colRef      = (col)           => collection(db,"users",currentUser.uid,col);
const itemDocRef  = (col,id)        => doc(db,"users",currentUser.uid,col,id);

/* ── FIRESTORE READ / WRITE ──────────────────────── */
async function loadUserData() {
  if (!currentUser) return;
  try {
    // Settings
    const snap = await getDoc(userDocRef());
    if (snap.exists()) userSettings = { ...userSettings, ...snap.data() };

    // Transactions
    const txSnap = await getDocs(query(colRef("transactions"), orderBy("createdAt","desc")));
    transactions = txSnap.docs.map(d => ({ id: d.id, ...d.data() }));

    // Budgets
    const bSnap = await getDocs(colRef("budgets"));
    budgets = bSnap.docs.map(d => ({ id: d.id, ...d.data() }));

    // Recurring
    const rSnap = await getDocs(colRef("recurring"));
    recurringTx = rSnap.docs.map(d => ({ id: d.id, ...d.data() }));

    // Goals
    const gSnap = await getDocs(colRef("goals"));
    goals = gSnap.docs.map(d => ({ id: d.id, ...d.data() }));

  } catch(e) { console.error("Load error:", e); }
}

async function saveTx(tx) {
  await setDoc(itemDocRef("transactions", tx.id), { ...tx, createdAt: serverTimestamp() });
}
async function deleteTxFS(id) {
  await deleteDoc(itemDocRef("transactions", id));
}
async function saveBudgetFS(b) {
  await setDoc(itemDocRef("budgets", b.id), b);
}
async function deleteBudgetFS(id) {
  await deleteDoc(itemDocRef("budgets", id));
}
async function saveRecurringFS(r) {
  await setDoc(itemDocRef("recurring", r.id), r);
}
async function deleteRecurringFS(id) {
  await deleteDoc(itemDocRef("recurring", id));
}
async function saveGoalFS(g) {
  await setDoc(itemDocRef("goals", g.id), g);
}
async function deleteGoalFS(id) {
  await deleteDoc(itemDocRef("goals", id));
}
async function saveSettings() {
  await setDoc(userDocRef(), userSettings, { merge: true });
}

/* ── CALCULATIONS ────────────────────────────────── */
const sumIncome  = list => (list??transactions).filter(t=>t.type==="income").reduce((s,t)=>s+t.amount,0);
const sumExpense = list => (list??transactions).filter(t=>t.type==="expense").reduce((s,t)=>s+t.amount,0);
const sumBalance = list => sumIncome(list) - sumExpense(list);

function filterByPeriod(period, list) {
  list = list ?? transactions;
  const now=new Date(), y=now.getFullYear(), m=now.getMonth();
  if (period==="month")   return list.filter(t=>{ const d=new Date(t.date+"T00:00:00"); return d.getFullYear()===y&&d.getMonth()===m; });
  if (period==="3months") { const from=new Date(y,m-2,1); return list.filter(t=>new Date(t.date+"T00:00:00")>=from); }
  if (period==="year")    return list.filter(t=>new Date(t.date+"T00:00:00").getFullYear()===y);
  return list;
}

function getMonthlyTrend(count=6) {
  const now=new Date(), out=[];
  for (let i=count-1;i>=0;i--) {
    const d=new Date(now.getFullYear(),now.getMonth()-i,1);
    const y=d.getFullYear(), m=d.getMonth();
    const label=d.toLocaleDateString("en-IN",{month:"short"});
    const list=transactions.filter(t=>{ const td=new Date(t.date+"T00:00:00"); return td.getFullYear()===y&&td.getMonth()===m; });
    out.push({ label, income:sumIncome(list), expense:sumExpense(list), savings:Math.max(0,sumBalance(list)) });
  }
  return out;
}

function getCatBreakdown(list) {
  const map={};
  (list??transactions).filter(t=>t.type==="expense").forEach(t=>{ map[t.category]=(map[t.category]||0)+t.amount; });
  return Object.entries(map).sort((a,b)=>b[1]-a[1]).map(([name,amount])=>({name,amount}));
}

const getThisMonthTx = () => filterByPeriod("month");

/* ── ANIMATED COUNTER ────────────────────────────── */
function animCount(el, target) {
  if (!el) return;
  const from=parseFloat(el.dataset.cur||"0"); target=parseFloat(target)||0;
  if (Math.abs(target-from)<0.01) { el.textContent=fmt(target); el.dataset.cur=target; return; }
  const dur=600, start=performance.now();
  (function step(now) {
    const p=Math.min((now-start)/dur,1), e=1-Math.pow(1-p,3);
    el.textContent=fmt(from+(target-from)*e);
    if(p<1) requestAnimationFrame(step);
    else { el.textContent=fmt(target); el.dataset.cur=target; }
  })(start);
}

/* ── PARTICLES ───────────────────────────────────── */
function initParticles(canvasId) {
  const canvas=document.getElementById(canvasId); if(!canvas)return;
  const ctx=canvas.getContext("2d");
  let W=canvas.parentElement?.offsetWidth||window.innerWidth, H=canvas.parentElement?.offsetHeight||window.innerHeight;
  canvas.width=W; canvas.height=H;
  const particles=Array.from({length:40},()=>({ x:Math.random()*W, y:Math.random()*H, vx:(Math.random()-.5)*.25, vy:(Math.random()-.5)*.25, r:Math.random()*1.5+.5, a:Math.random() }));
  (function tick() {
    ctx.clearRect(0,0,W,H);
    const isDark=document.documentElement.getAttribute("data-theme")==="dark";
    particles.forEach(p=>{ p.x+=p.vx; p.y+=p.vy; if(p.x<0)p.x=W; if(p.x>W)p.x=0; if(p.y<0)p.y=H; if(p.y>H)p.y=0; ctx.beginPath(); ctx.arc(p.x,p.y,p.r,0,Math.PI*2); ctx.fillStyle=`rgba(139,92,246,${isDark?p.a*.35:p.a*.12})`; ctx.fill(); });
    requestAnimationFrame(tick);
  })();
}

/* ── THEME ───────────────────────────────────────── */
function initTheme() {
  const saved=localStorage.getItem("flowt_theme")||"dark";
  document.documentElement.setAttribute("data-theme",saved);
  updateThemeUI(saved);
}
function setTheme(t) {
  document.documentElement.setAttribute("data-theme",t);
  localStorage.setItem("flowt_theme",t);
  updateThemeUI(t);
}
function updateThemeUI(t) {
  document.querySelectorAll(".theme-opt").forEach(o=>o.classList.toggle("active",o.dataset.themeOpt===t));
}

/* ═══════════════════════════════════════════════════
   AUTH FUNCTIONS
═══════════════════════════════════════════════════ */
function showLogin()  { document.getElementById("loginForm").style.display=""; document.getElementById("signupForm").style.display="none"; document.getElementById("forgotForm").style.display="none"; setAuthTab("login"); }
function showSignup() { document.getElementById("loginForm").style.display="none"; document.getElementById("signupForm").style.display=""; document.getElementById("forgotForm").style.display="none"; setAuthTab("signup"); }
function showForgot() { document.getElementById("loginForm").style.display="none"; document.getElementById("signupForm").style.display="none"; document.getElementById("forgotForm").style.display=""; }
function setAuthTab(tab) {
  document.getElementById("loginTab")?.classList.toggle("active", tab==="login");
  document.getElementById("signupTab")?.classList.toggle("active", tab==="signup");
}
function setAuthError(formId, msg)    { const el=document.getElementById(formId+"Error");    if(el)el.textContent=msg; }
function setAuthSuccess(formId, msg)  { const el=document.getElementById(formId+"Success");  if(el)el.textContent=msg; }
function setAuthLoading(btnId, spinnerId, loading) {
  const btn=document.getElementById(btnId), sp=document.getElementById(spinnerId);
  const lbl=document.getElementById(btnId+"Label");
  if(btn) btn.disabled=loading;
  if(sp)  sp.style.display=loading?"inline-block":"none";
  if(lbl) lbl.style.opacity=loading?"0.5":"1";
}

async function handleLogin() {
  const email=(document.getElementById("loginEmail")?.value||"").trim();
  const password=document.getElementById("loginPassword")?.value||"";
  setAuthError("login","");
  if(!email||!password){ setAuthError("login","Please fill in all fields."); return; }
  setAuthLoading("loginBtn","loginSpinner",true);
  try {
    await signInWithEmailAndPassword(auth,email,password);
    // onAuthStateChanged handles the rest
  } catch(e) {
    setAuthLoading("loginBtn","loginSpinner",false);
    setAuthError("login", getFriendlyError(e.code));
  }
}

async function handleSignup() {
  const name=(document.getElementById("signupName")?.value||"").trim();
  const email=(document.getElementById("signupEmail")?.value||"").trim();
  const password=document.getElementById("signupPassword")?.value||"";
  const confirm=document.getElementById("signupConfirm")?.value||"";
  setAuthError("signup","");
  if(!name||!email||!password){ setAuthError("signup","Please fill in all fields."); return; }
  if(password.length<6){ setAuthError("signup","Password must be at least 6 characters."); return; }
  if(password!==confirm){ setAuthError("signup","Passwords do not match."); return; }
  setAuthLoading("signupBtn","signupSpinner",true);
  try {
    const cred=await createUserWithEmailAndPassword(auth,email,password);
    await updateProfile(cred.user,{ displayName: name });
    // Save user doc
    await setDoc(doc(db,"users",cred.user.uid),{ name, email, currency:"INR", createdAt: serverTimestamp() });
  } catch(e) {
    setAuthLoading("signupBtn","signupSpinner",false);
    setAuthError("signup", getFriendlyError(e.code));
  }
}

async function handleGoogleAuth() {
  try {
    const result=await signInWithPopup(auth,provider);
    const user=result.user;
    // First time? Create user doc
    const snap=await getDoc(doc(db,"users",user.uid));
    if(!snap.exists()) {
      await setDoc(doc(db,"users",user.uid),{ name:user.displayName||"User", email:user.email, currency:"INR", createdAt:serverTimestamp() });
    }
  } catch(e) { setAuthError("login", getFriendlyError(e.code)); }
}

async function handleForgotPassword() {
  const email=(document.getElementById("forgotEmail")?.value||"").trim();
  setAuthError("forgot",""); setAuthSuccess("forgot","");
  if(!email){ setAuthError("forgot","Please enter your email."); return; }
  setAuthLoading("forgotBtn","forgotSpinner",true);
  try {
    await sendPasswordResetEmail(auth,email);
    setAuthSuccess("forgot","Reset link sent! Check your inbox.");
    setAuthLoading("forgotBtn","forgotSpinner",false);
  } catch(e) {
    setAuthLoading("forgotBtn","forgotSpinner",false);
    setAuthError("forgot", getFriendlyError(e.code));
  }
}

function getFriendlyError(code) {
  const map={
    "auth/user-not-found":       "No account found with this email.",
    "auth/wrong-password":       "Incorrect password. Please try again.",
    "auth/email-already-in-use": "Email already registered. Try signing in.",
    "auth/invalid-email":        "Please enter a valid email address.",
    "auth/weak-password":        "Password should be at least 6 characters.",
    "auth/popup-closed-by-user": "Google sign-in was cancelled.",
    "auth/too-many-requests":    "Too many attempts. Please wait a moment.",
    "auth/network-request-failed":"Network error. Check your connection.",
    "auth/invalid-credential":   "Incorrect email or password.",
  };
  return map[code] || "Something went wrong. Please try again.";
}

async function handleSignOut() {
  try {
    await signOut(auth);
    // Reset state
    transactions=[]; budgets=[]; recurringTx=[]; goals=[]; notifications=[];
    currentUser=null;
    showAuthScreen();
    showToast("Signed out successfully","info");
  } catch(e) { showToast("Error signing out","error"); }
}

/* ── SCREEN TRANSITIONS ──────────────────────────── */
function showAuthScreen() {
  document.getElementById("authScreen").style.display="flex";
  document.getElementById("appScreen").style.display="none";
  document.getElementById("loadingScreen").style.display="none";
  initParticles("authParticles");
}

function showLoadingScreen(msg="Loading your finances…") {
  document.getElementById("authScreen").style.display="none";
  document.getElementById("appScreen").style.display="none";
  document.getElementById("loadingScreen").style.display="flex";
  document.getElementById("loadingMsg").textContent=msg;
  // Animate progress bar
  let pct=0;
  const bar=document.getElementById("loadingBarFill");
  const interval=setInterval(()=>{ pct=Math.min(pct+Math.random()*15,90); if(bar)bar.style.width=pct+"%"; },200);
  return ()=>{ clearInterval(interval); if(bar)bar.style.width="100%"; };
}

function showAppScreen() {
  document.getElementById("authScreen").style.display="none";
  document.getElementById("loadingScreen").style.display="none";
  document.getElementById("appScreen").style.display="block";
  initParticles("particleCanvas");
}

/* ── AUTH STATE LISTENER ─────────────────────────── */
function initAuth() {
  onAuthStateChanged(auth, async (user) => {
    if (user) {
      currentUser = user;
      const finishLoading = showLoadingScreen("Loading your finances…");
      await loadUserData();
      await applyRecurring();
      finishLoading();
      setTimeout(() => {
        showAppScreen();
        updateProfileUI();
        setupAppEvents();
        renderDashboard();
        switchView("dashboard", false);
        staggerCards();
      }, 400);
    } else {
      currentUser = null;
      showAuthScreen();
    }
  });
}

/* ── NAVIGATION ──────────────────────────────────── */
const breadcrumbs = { dashboard:"Dashboard", analytics:"Analytics", transactions:"Transactions", calendar:"Calendar", budgets:"Budgets", goals:"Goals", recurring:"Recurring", reports:"Reports", insights:"Insights", add:"Add Entry", settings:"Settings" };

function switchView(v, animate=true) {
  if (!document.getElementById("view-"+v)) return;
  document.querySelectorAll(".view").forEach(el=>el.classList.remove("active"));
  document.querySelectorAll(".nav-btn[data-view],.mnav-btn[data-view]").forEach(b=>b.classList.remove("active"));
  const el=document.getElementById("view-"+v); if(el)el.classList.add("active");
  document.querySelectorAll(`[data-view="${v}"]`).forEach(b=>{
    if(b.classList.contains("nav-btn")||b.classList.contains("mnav-btn")) b.classList.add("active");
  });
  const bc=document.getElementById("topbarCrumb"); if(bc)bc.textContent=breadcrumbs[v]||v;
  activeView=v;
  closeAllPanels();
  if(v==="dashboard")    renderDashboard();
  if(v==="analytics")    renderAnalytics();
  if(v==="transactions") renderTransactions();
  if(v==="calendar")     renderCalendar();
  if(v==="budgets")      renderBudgets();
  if(v==="goals")        renderGoals();
  if(v==="recurring")    renderRecurring();
  if(v==="insights")     renderInsights();
  if(v==="add")          renderQuickStats();
}

/* ── DASHBOARD ───────────────────────────────────── */
function renderDashboard() {
  const income=sumIncome(), expense=sumExpense(), balance=sumBalance();
  const pct=income>0?Math.max(0,Math.min(((income-expense)/income)*100,100)):0;
  const monthTx=getThisMonthTx();
  const mIncome=sumIncome(monthTx), mExpense=sumExpense(monthTx);

  animCount(document.getElementById("heroBalance"), balance);
  const hb=document.getElementById("heroBalance"); if(hb)hb.className="hero-bal"+(balance<0?" negative":"");
  setText("hcIncome",  fmt(income));
  setText("hcExpense", fmt(expense));
  setPct("heroBar",    pct);
  setText("heroBarLabel", `Savings rate: ${pct.toFixed(1)}%`);
  setText("heroBarRight", `${fmt(Math.max(0,sumBalance(monthTx)))} saved this month`);

  // Trend vs last month
  const now=new Date();
  const lmTx=transactions.filter(t=>{ const d=new Date(t.date+"T00:00:00"); return d.getFullYear()===new Date(now.getFullYear(),now.getMonth()-1,1).getFullYear()&&d.getMonth()===new Date(now.getFullYear(),now.getMonth()-1,1).getMonth(); });
  const lmInc=sumIncome(lmTx);
  const trendPct=lmInc>0?((mIncome-lmInc)/lmInc*100):0;
  const tb=document.getElementById("trendBadge");
  if(tb){ tb.textContent=(trendPct>=0?"↑ ":"↓ ")+Math.abs(trendPct).toFixed(1)+"%"; tb.className="trend-badge "+(trendPct>=0?"positive":"negative"); }

  // Health score ring
  const score=calcHealthScore();
  setText("healthNum", score);
  const arc=document.getElementById("healthArc");
  if(arc){ const c=264; arc.style.transition="stroke-dashoffset .8s ease"; arc.setAttribute("stroke-dashoffset", c-(score/100)*c); }

  // Stat cards
  animCount(document.getElementById("dashIncome"),  income);
  animCount(document.getElementById("dashExpense"), expense);
  animCount(document.getElementById("dashSavings"), Math.max(0,balance));
  setText("dashTxCount", transactions.length);
  setText("incBadge",  transactions.filter(t=>t.type==="income").length+" entries");
  setText("expBadge",  transactions.filter(t=>t.type==="expense").length+" entries");
  setText("savBadge",  pct.toFixed(1)+"% rate");
  setText("txBadge",   transactions.length+" total");

  // Sparklines
  const trend=getMonthlyTrend(6);
  buildSparkline("incSparkline",  trend.map(d=>d.income),  "#10B981");
  buildSparkline("expSparkline",  trend.map(d=>d.expense), "#EF4444");
  buildSparkline("savSparkline",  trend.map(d=>d.savings), "#8B5CF6");
  buildSparkline("txSparkline",   trend.map((_,i)=>i*3+1), "#06B6D4");

  // Greeting
  const h=new Date().getHours();
  setText("dashGreeting", h<12?"Good morning ☀️":h<17?"Good afternoon 👋":"Good evening 🌙");

  // Date
  setText("currentDate", new Date().toLocaleDateString("en-IN",{weekday:"long",day:"numeric",month:"long",year:"numeric"}));

  // Charts
  buildLineChart();
  buildDonut();
  renderBudgetAlerts("dashBudgetAlerts");
  renderList(document.getElementById("recentList"), transactions.slice(0,5));
}

function setText(id, val) { const el=document.getElementById(id); if(el)el.textContent=val; }
function setPct(id, pct)  { const el=document.getElementById(id); if(el)el.style.width=pct+"%"; }

function calcHealthScore() {
  if(!transactions.length) return 0;
  const inc=sumIncome(), exp=sumExpense();
  const ratio=inc>0?Math.max(0,Math.min((inc-exp)/inc,1)):0;
  const bScore=calcBudgetHealthScore();
  const divScore=Math.min(getCatBreakdown().length/5,1);
  return Math.round((ratio*.5+bScore*.3+divScore*.2)*100);
}
function calcBudgetHealthScore() {
  if(!budgets.length) return 0.5;
  const monthTx=getThisMonthTx(); let ok=0;
  budgets.forEach(b=>{ const s=monthTx.filter(t=>t.type==="expense"&&t.category===b.category).reduce((s,t)=>s+t.amount,0); if(s<=b.limit)ok++; });
  return ok/budgets.length;
}

/* ── SPARKLINES ──────────────────────────────────── */
function buildSparkline(id, data, color) {
  const el=document.getElementById(id); if(!el)return;
  const max=Math.max(...data,1);
  el.innerHTML=data.map(v=>`<div class="spark-bar" style="height:${Math.max((v/max)*100,8)}%;background:${color}"></div>`).join("");
}

/* ── LINE CHART ──────────────────────────────────── */
function buildLineChart() {
  const el=document.getElementById("lineChartWrap"); if(!el)return;
  const data=getMonthlyTrend(6);
  if(!data.some(d=>d.income>0||d.expense>0)){el.innerHTML='<div class="no-data-msg" style="padding:60px 0;text-align:center;color:var(--text-3);font-size:.82rem">Add transactions to see your trend</div>';return;}
  const max=Math.max(...data.flatMap(d=>[d.income,d.expense]),1);
  const W=el.clientWidth||380, H=180, pad=20;
  const pts=arr=>arr.map((v,i)=>`${pad+i*(W-pad*2)/(arr.length-1)},${H-pad-(v/max)*(H-pad*2)}`).join(" ");
  el.innerHTML=`<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:180px;overflow:visible">
    <polyline points="${pts(data.map(d=>d.income))}"  fill="none" stroke="#10B981" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
    <polyline points="${pts(data.map(d=>d.expense))}" fill="none" stroke="#EF4444" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
    ${data.map((d,i)=>{
      const x=pad+i*(W-pad*2)/(data.length-1);
      const yi=H-pad-(d.income/max)*(H-pad*2), ye=H-pad-(d.expense/max)*(H-pad*2);
      return `<circle cx="${x}" cy="${yi}" r="4" fill="#10B981" stroke="var(--surface)" stroke-width="2"><title>Income: ${fmt(d.income)}</title></circle>
              <circle cx="${x}" cy="${ye}" r="4" fill="#EF4444" stroke="var(--surface)" stroke-width="2"><title>Expense: ${fmt(d.expense)}</title></circle>
              <text x="${x}" y="${H}" text-anchor="middle" font-size="9" fill="var(--text-3)" font-family="Inter">${d.label}</text>`;
    }).join("")}
  </svg>`;
}

/* ── DONUT CHART ─────────────────────────────────── */
const COLORS=["#8B5CF6","#EC4899","#06B6D4","#10B981","#F59E0B","#EF4444","#3B82F6"];
function buildDonut() {
  const wrap=document.getElementById("donutWrap"), legend=document.getElementById("donutLegend");
  if(!wrap)return;
  const bd=getCatBreakdown();
  if(!bd.length){wrap.innerHTML='<div class="donut-empty">No expense data yet</div>';if(legend)legend.innerHTML="";return;}
  const total=bd.reduce((s,c)=>s+c.amount,0), R=44, cx=65, cy=65, circ=2*Math.PI*R;
  let offset=0;
  const slices=bd.slice(0,7).map((c,i)=>{
    const pct=c.amount/total, dash=pct*circ, gap=circ-dash;
    const s=`<circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="${COLORS[i%COLORS.length]}" stroke-width="18" stroke-dasharray="${dash} ${gap}" stroke-dashoffset="${-offset}" transform="rotate(-90 ${cx} ${cy})"><title>${c.name}: ${fmt(c.amount)}</title></circle>`;
    offset+=dash; return s;
  }).join("");
  wrap.innerHTML=`<svg viewBox="0 0 130 130" style="width:130px;height:130px">${slices}</svg><div class="donut-center"><span class="donut-center-pct">${fmt(total)}</span><span class="donut-center-lbl">Spent</span></div>`;
  if(legend)legend.innerHTML=bd.slice(0,5).map((c,i)=>`<div class="donut-leg-item"><div class="donut-leg-dot" style="background:${COLORS[i%COLORS.length]}"></div><span>${esc(c.name)}</span><span class="donut-leg-val">${((c.amount/total)*100).toFixed(0)}%</span></div>`).join("");
}

/* ── BUDGET ALERTS ───────────────────────────────── */
function renderBudgetAlerts(containerId) {
  const el=document.getElementById(containerId); if(!el)return;
  if(!budgets.length){el.innerHTML="";return;}
  const monthTx=getThisMonthTx();
  const alerts=budgets.map(b=>{
    const spent=monthTx.filter(t=>t.type==="expense"&&t.category===b.category).reduce((s,t)=>s+t.amount,0);
    const pct=(spent/b.limit)*100;
    return pct>=80?{...b,spent,pct}:null;
  }).filter(Boolean);
  if(!alerts.length){el.innerHTML="";return;}
  el.innerHTML=alerts.map(a=>{
    const over=a.pct>=100;
    return `<div class="budget-alert-item ${over?"over":"warn"}"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M10 3l8 14H2L10 3z"/><path d="M10 8v4M10 14h.01"/></svg><span>${over?"Over":"Near"} budget — <strong>${esc(a.category)}</strong>: ${fmt(a.spent)} of ${fmt(a.limit)} (${a.pct.toFixed(0)}%)</span></div>`;
  }).join("");
}

/* ── ANALYTICS ───────────────────────────────────── */
function renderAnalytics() {
  const list=filterByPeriod(analyticsPeriod);
  const income=sumIncome(list), expense=sumExpense(list);
  const pct=income>0?Math.max(0,Math.min(((income-expense)/income)*100,100)):0;
  const arc=document.getElementById("savingsArc");
  if(arc){ const c=314; arc.setAttribute("stroke-dasharray",c); arc.setAttribute("stroke-dashoffset",c-(pct/100)*c); arc.style.transition="stroke-dashoffset .8s ease"; }
  setText("savingsRingPct", pct.toFixed(0)+"%");
  setText("savingsNote", income===0?"Add income to see savings rate.":pct>=20?`Great! Saving ${pct.toFixed(1)}% of income.`:pct>0?`Saving ${pct.toFixed(1)}% — aim for 20%+`:"Expenses exceed income.");
  buildCatBars("analyticsCatBars", list);
  buildBarChart("analyticsBarChart", getMonthlyTrend(6));
  buildAreaChart("savingsGrowthChart", getMonthlyTrend(6));
  buildBudgetUtilChart();
}

function buildCatBars(id, list) {
  const el=document.getElementById(id); if(!el)return;
  const bd=getCatBreakdown(list), tot=bd.reduce((s,c)=>s+c.amount,0);
  if(!bd.length){el.innerHTML='<div class="empty-msg">No expense data</div>';return;}
  el.innerHTML=bd.map(c=>{ const p=tot>0?(c.amount/tot)*100:0; return `<div class="cbar-item"><div class="cbar-row"><span class="cbar-name">${esc(c.name)}</span><span class="cbar-val">${fmt(c.amount)} <span style="color:var(--text-3);font-size:.62rem">${p.toFixed(1)}%</span></span></div><div class="cbar-track"><div class="cbar-fill" style="width:${p}%"></div></div></div>`; }).join("");
}

function buildBarChart(id, data) {
  const el=document.getElementById(id); if(!el)return;
  if(!data.some(d=>d.income>0||d.expense>0)){el.innerHTML='<div class="empty-msg">Add transactions to see trend</div>';return;}
  const max=Math.max(...data.flatMap(d=>[d.income,d.expense]),1);
  el.innerHTML=data.map(d=>{ const ih=Math.round((d.income/max)*130), eh=Math.round((d.expense/max)*130); return `<div class="bcol"><div class="bcol-bars"><div class="bbar income" style="height:${Math.max(ih,4)}px" title="${d.label} Income: ${fmt(d.income)}"></div><div class="bbar expense" style="height:${Math.max(eh,4)}px" title="${d.label} Expense: ${fmt(d.expense)}"></div></div><div class="bcol-label">${d.label}</div></div>`; }).join("");
}

function buildAreaChart(id, data) {
  const el=document.getElementById(id); if(!el)return;
  const max=Math.max(...data.map(d=>d.savings),1);
  if(max===0){el.innerHTML='<div class="empty-msg">No savings data</div>';return;}
  el.innerHTML=data.map(d=>{ const h=Math.max(Math.round((d.savings/max)*100),4); return `<div class="area-bar" style="height:${h}px" title="${d.label}: ${fmt(d.savings)}"></div>`; }).join("");
}

function buildBudgetUtilChart() {
  const el=document.getElementById("budgetUtilChart"); if(!el)return;
  if(!budgets.length){el.innerHTML='<div class="empty-msg">Set budgets to see utilization</div>';return;}
  const monthTx=getThisMonthTx();
  el.innerHTML=budgets.map(b=>{
    const spent=monthTx.filter(t=>t.type==="expense"&&t.category===b.category).reduce((s,t)=>s+t.amount,0);
    const pct=Math.min((spent/b.limit)*100,100);
    const color=pct>=100?"var(--danger)":pct>=80?"var(--warn)":"var(--income)";
    return `<div class="util-item"><div class="util-row"><span class="util-name">${esc(b.category)}</span><span class="util-pct" style="color:${color}">${pct.toFixed(0)}% — ${fmt(spent)} / ${fmt(b.limit)}</span></div><div class="util-track"><div class="util-fill" style="width:${pct}%;background:${color}"></div></div></div>`;
  }).join("");
}

/* ── TRANSACTIONS VIEW ───────────────────────────── */
function renderTransactions() {
  let list=transactions.filter(t=>txFilter==="all"||t.type===txFilter);
  if(txSearch.trim()){const q=txSearch.toLowerCase();list=list.filter(t=>t.desc.toLowerCase().includes(q)||t.category.toLowerCase().includes(q)||(t.notes||"").toLowerCase().includes(q));}
  if(txDateFrom) list=list.filter(t=>t.date>=txDateFrom);
  if(txDateTo)   list=list.filter(t=>t.date<=txDateTo);
  if(txSort==="date-desc")    list.sort((a,b)=>b.date.localeCompare(a.date)||b.id.localeCompare(a.id));
  else if(txSort==="date-asc")    list.sort((a,b)=>a.date.localeCompare(b.date));
  else if(txSort==="amount-desc") list.sort((a,b)=>b.amount-a.amount);
  else if(txSort==="amount-asc")  list.sort((a,b)=>a.amount-b.amount);
  const sum=document.getElementById("txSummaryBar");
  if(sum&&list.length>0){ const inc=sumIncome(list),exp=sumExpense(list),bal=sumBalance(list); sum.innerHTML=`<span>📋 ${list.length} transactions</span><span style="color:var(--income)">▲ ${fmt(inc)}</span><span style="color:var(--expense)">▼ ${fmt(exp)}</span><span>Balance: ${fmt(bal)}</span>`; }
  else if(sum) sum.innerHTML="";
  renderList(document.getElementById("txList"), list, true);
  updateBulkBar();
}

/* ── LIST RENDERER ───────────────────────────────── */
function renderList(container, list, showCheckbox=false) {
  if(!container)return;
  if(!list||!list.length){container.innerHTML=`<li class="tx-empty-state"><div class="tx-empty-icon">💸</div><p>No transactions found</p><span>Add an entry or adjust filters</span></li>`;return;}
  container.innerHTML=list.map(tx=>`
    <li class="tx-item ${tx.type}-tx" data-id="${tx.id}">
      ${showCheckbox?`<input type="checkbox" class="tx-checkbox" data-id="${tx.id}" ${selectedTxIds.has(tx.id)?"checked":""}>`:""}
      <div class="tx-dot ${tx.type}">
        ${tx.type==="income"?`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 12V4M4 8l4-4 4 4"/></svg>`:`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 4v8M4 8l4 4 4-4"/></svg>`}
      </div>
      <div class="tx-info">
        <div class="tx-desc" title="${esc(tx.desc)}">${esc(tx.desc)}</div>
        <div class="tx-meta">
          <span class="tx-cat">${esc(tx.category)}</span>
          <span class="tx-date-label">${fmtDate(tx.date)}</span>
          ${tx.recurring?`<span class="tx-rec-badge">🔁 ${esc(tx.recurFreq||"recurring")}</span>`:""}
          ${tx.notes?`<span class="tx-notes-snip" title="${esc(tx.notes)}">📝 ${esc(tx.notes)}</span>`:""}
        </div>
      </div>
      <span class="tx-amount ${tx.type}">${tx.type==="income"?"+":"−"}${fmt(tx.amount)}</span>
      <button class="tx-del" data-id="${tx.id}" title="Delete">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="2,4 4,4 14,4"/><path d="M13 4l-.8 9.3H3.8L3 4"/><path d="M6.5 7v4M9.5 7v4"/></svg>
      </button>
    </li>`).join("");
}

/* ── CALENDAR ────────────────────────────────────── */
function renderCalendar() {
  const now=new Date();
  if(calYear===undefined){calYear=now.getFullYear();calMonth=now.getMonth();}
  setText("calMonthLabel", new Date(calYear,calMonth,1).toLocaleDateString("en-IN",{month:"long",year:"numeric"}));
  const grid=document.getElementById("calendarGrid"); if(!grid)return;
  const first=new Date(calYear,calMonth,1), last=new Date(calYear,calMonth+1,0);
  const startDay=first.getDay();
  const monthTx=transactions.filter(t=>{ const d=new Date(t.date+"T00:00:00"); return d.getFullYear()===calYear&&d.getMonth()===calMonth; });
  const txByDay={};
  monthTx.forEach(t=>{ const d=new Date(t.date+"T00:00:00").getDate(); (txByDay[d]=txByDay[d]||[]).push(t); });
  const dayLabels=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].map(d=>`<div class="cal-day-lbl">${d}</div>`).join("");
  let cells="";
  for(let i=0;i<startDay;i++) cells+=`<div class="cal-day other-month"></div>`;
  for(let d=1;d<=last.getDate();d++){
    const dTx=txByDay[d]||[];
    const isToday=calYear===now.getFullYear()&&calMonth===now.getMonth()&&d===now.getDate();
    const hasInc=dTx.some(t=>t.type==="income"), hasExp=dTx.some(t=>t.type==="expense");
    const cls=`cal-day${isToday?" today":""}${hasInc&&hasExp?" has-both":hasInc?" has-income":hasExp?" has-expense":""}`;
    const net=sumIncome(dTx)-sumExpense(dTx);
    const amtHtml=dTx.length?`<div class="cal-day-amt ${net>=0?"income":"expense"}">${net>=0?"+":""}${fmt(net)}</div>`:"";
    cells+=`<div class="${cls}" data-day="${d}"><div class="cal-day-num">${d}</div><div class="cal-day-dots">${dTx.slice(0,4).map(t=>`<div class="cal-dot ${t.type}"></div>`).join("")}</div>${amtHtml}</div>`;
  }
  grid.innerHTML=dayLabels+cells;
  grid.querySelectorAll(".cal-day[data-day]").forEach(el=>{
    el.addEventListener("click",()=>{
      const day=parseInt(el.dataset.day);
      const detail=document.getElementById("calDayDetail"); if(!detail)return;
      setText("calDetailTitle", new Date(calYear,calMonth,day).toLocaleDateString("en-IN",{weekday:"long",day:"numeric",month:"long"}));
      renderList(document.getElementById("calDetailList"), txByDay[day]||[]);
      detail.style.display="block";
    });
  });
}

/* ── BUDGETS ─────────────────────────────────────── */
function renderBudgets() {
  const monthTx=getThisMonthTx();
  const totalBudget=budgets.reduce((s,b)=>s+b.limit,0);
  const totalSpent=budgets.reduce((s,b)=>s+monthTx.filter(t=>t.type==="expense"&&t.category===b.category).reduce((ss,t)=>ss+t.amount,0),0);
  const ov=document.getElementById("budgetsOverview");
  if(ov)ov.innerHTML=`<div class="budget-ov-card"><div class="budget-ov-lbl">Total Budget</div><div class="budget-ov-val">${fmt(totalBudget)}</div></div><div class="budget-ov-card"><div class="budget-ov-lbl">Total Spent</div><div class="budget-ov-val" style="color:var(--danger)">${fmt(totalSpent)}</div></div><div class="budget-ov-card"><div class="budget-ov-lbl">Remaining</div><div class="budget-ov-val" style="color:var(--income)">${fmt(Math.max(0,totalBudget-totalSpent))}</div></div>`;
  const grid=document.getElementById("budgetCardsGrid"); if(!grid)return;
  if(!budgets.length){grid.innerHTML=`<div class="empty-full"><div class="empty-icon-lg">💰</div><p>No budgets set</p><span>Click "New Budget" to set a monthly limit</span></div>`;return;}
  grid.innerHTML=budgets.map(b=>{
    const spent=monthTx.filter(t=>t.type==="expense"&&t.category===b.category).reduce((s,t)=>s+t.amount,0);
    const pct=Math.min((spent/b.limit)*100,100);
    const color=pct>=100?"var(--danger)":pct>=80?"var(--warn)":"var(--income)";
    return `<div class="budget-card"><div class="budget-card-hd"><span class="budget-cat">${esc(b.category)}</span><button class="budget-del" data-budget-id="${b.id}"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="2,4 4,4 14,4"/><path d="M13 4l-.8 9.3H3.8L3 4"/></svg></button></div><div class="budget-amts"><span class="budget-spent" style="color:${color}">${fmt(spent)}</span><span class="budget-limit">of ${fmt(b.limit)}</span></div><div class="budget-prog-track"><div class="budget-prog-fill" style="width:${pct}%;background:${color}"></div></div><div class="budget-status-row"><span style="color:${color}">${pct>=100?`🚨 Over by ${fmt(spent-b.limit)}`:`✅ ${fmt(b.limit-spent)} left`}</span><span style="color:var(--text-3)">${pct.toFixed(0)}% used</span></div></div>`;
  }).join("");
}

/* ── GOALS ───────────────────────────────────────── */
function renderGoals() {
  const grid=document.getElementById("goalsGrid"); if(!grid)return;
  if(!goals.length){grid.innerHTML=`<div class="empty-full"><div class="empty-icon-lg">🎯</div><p>No goals yet</p><span>Create a savings goal to track your progress</span></div>`;return;}
  grid.innerHTML=goals.map(g=>{
    const current=Math.min(g.saved||0,g.target), pct=Math.min((current/g.target)*100,100), done=pct>=100;
    const dl=g.deadline?new Date(g.deadline+"T00:00:00"):null;
    const daysLeft=dl?Math.ceil((dl-new Date())/(1000*60*60*24)):null;
    return `<div class="goal-card">${done?`<div class="goal-badge">🏆 Achieved!</div>`:""}
      <div class="goal-card-hd"><span class="goal-emoji">${esc(g.emoji||"🎯")}</span><div><div class="goal-name">${esc(g.name)}</div><div class="goal-deadline">${dl?(daysLeft>=0?`${daysLeft} days left`:"Deadline passed"):"No deadline"}</div></div></div>
      <div class="goal-amounts"><span class="goal-current">${fmt(current)}</span><span class="goal-target">of ${fmt(g.target)}</span></div>
      <div class="goal-prog-track"><div class="goal-prog-fill" style="width:${pct}%"></div></div>
      <div class="goal-status"><span class="goal-pct">${pct.toFixed(0)}% complete</span><span class="goal-remaining">${fmt(g.target-current)} to go</span></div>
      ${!done?`<button class="goal-contrib-btn" data-goal-id="${g.id}">+ Add Contribution</button>`:""}
      <button class="goal-del" data-goal-id="${g.id}"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="2,4 4,4 14,4"/><path d="M13 4l-.8 9.3H3.8L3 4"/></svg></button>
    </div>`;
  }).join("");
}

/* ── RECURRING ───────────────────────────────────── */
function renderRecurring() {
  const el=document.getElementById("recurringList"); if(!el)return;
  if(!recurringTx.length){el.innerHTML=`<li class="tx-empty-state"><div class="tx-empty-icon">🔁</div><p>No recurring transactions</p><span>Enable "Recurring" when adding an entry</span></li>`;return;}
  el.innerHTML=recurringTx.map(r=>`
    <li class="tx-item ${r.type}-tx">
      <div class="tx-dot ${r.type}">${r.type==="income"?`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 12V4M4 8l4-4 4 4"/></svg>`:`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 4v8M4 8l4 4 4-4"/></svg>`}</div>
      <div class="tx-info"><div class="tx-desc">${esc(r.desc)}</div><div class="tx-meta"><span class="tx-cat">${esc(r.category)}</span><span class="tx-rec-badge">🔁 ${esc(r.recurFreq||"monthly")}</span><span class="tx-date-label">Last: ${r.lastApplied?fmtDate(r.lastApplied):"Never"}</span></div></div>
      <span class="tx-amount ${r.type}">${r.type==="income"?"+":"−"}${fmt(r.amount)}</span>
      <button class="tx-del" data-recurring-id="${r.id}"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="2,4 4,4 14,4"/><path d="M13 4l-.8 9.3H3.8L3 4"/></svg></button>
    </li>`).join("");
}

/* ── INSIGHTS ────────────────────────────────────── */
function renderInsights() {
  const grid=document.getElementById("insightsGrid"); if(!grid)return;
  const inc=sumIncome(), exp=sumExpense(), bal=sumBalance();
  const pct=inc>0?((inc-exp)/inc*100):0;
  const bd=getCatBreakdown();
  // Health meters
  const spendRatio=inc>0?Math.min(exp/inc,1):1;
  setHealthMeter("spendingFill","spendingScore",100-spendRatio*100);
  setHealthMeter("savingsFill","savingsScore",pct);
  setHealthMeter("budgetFill","budgetScore",calcBudgetHealthScore()*100);
  // Insights
  if(!transactions.length){grid.innerHTML=`<div class="empty-full"><div class="empty-icon-lg">💡</div><p>No insights yet</p><span>Add transactions to unlock smart financial insights</span></div>`;return;}
  const insights=[];
  if(pct>=20) insights.push({icon:"🌟",title:"Strong savings habit",body:`You're saving ${pct.toFixed(1)}% of income — above the recommended 20%. Excellent!`,type:"good"});
  else if(pct>0) insights.push({icon:"💡",title:"Boost your savings",body:`You're saving ${pct.toFixed(1)}%. Aim for 20% by reducing discretionary spending.`,type:"tip"});
  else if(inc>0) insights.push({icon:"🚨",title:"Spending exceeds income",body:`Your expenses (${fmt(exp)}) exceed income (${fmt(inc)}). Review your largest categories.`,type:"alert"});
  if(bd.length>0){const top=bd[0],topPct=(top.amount/exp*100);if(topPct>40)insights.push({icon:"🔍",title:`High ${top.name} spending`,body:`${top.name} is ${topPct.toFixed(0)}% of expenses (${fmt(top.amount)}). Set a budget to control it.`,type:"tip"});}
  const overBudget=budgets.filter(b=>{const s=getThisMonthTx().filter(t=>t.type==="expense"&&t.category===b.category).reduce((s,t)=>s+t.amount,0);return s>b.limit;});
  if(overBudget.length>0) insights.push({icon:"⚠️",title:`Over budget in ${overBudget.length} categor${overBudget.length>1?"ies":"y"}`,body:`Exceeded budget: ${overBudget.map(b=>b.category).join(", ")}. Review spending.`,type:"alert"});
  if(recurringTx.length>0){const mRec=recurringTx.filter(r=>r.recurFreq==="monthly").reduce((s,r)=>s+(r.type==="expense"?r.amount:0),0);if(mRec>0)insights.push({icon:"🔁",title:"Recurring commitments",body:`${fmt(mRec)}/month in recurring expenses, auto-applied on each login.`,type:"tip"});}
  if(goals.length>0) insights.push({icon:"🎯",title:`${goals.filter(g=>(g.saved||0)<g.target).length} active goals`,body:"Keep contributing to your savings goals. Small consistent amounts add up fast!",type:"tip"});
  insights.push({icon:"📊",title:"Overall summary",body:`${transactions.length} transactions | Income: ${fmt(inc)} | Expenses: ${fmt(exp)} | Net: ${fmt(bal)}`,type:"good"});
  insights.push({icon:"💳",title:"50/30/20 Rule",body:"Try: 50% needs, 30% wants, 20% savings. Track categories consistently for better insights.",type:"tip"});
  grid.innerHTML=insights.map(i=>`<div class="insight-card"><div class="insight-icon">${i.icon}</div><div class="insight-title">${esc(i.title)}</div><div class="insight-body">${esc(i.body)}</div><span class="insight-type ${i.type}">${i.type.toUpperCase()}</span></div>`).join("");
}
function setHealthMeter(fillId,scoreId,pct) {
  pct=Math.max(0,Math.min(pct,100));
  const f=document.getElementById(fillId); if(f){f.style.width=pct+"%";f.style.background=pct>=70?"var(--income)":pct>=40?"var(--warn)":"var(--danger)";}
  const s=document.getElementById(scoreId); if(s)s.textContent=pct.toFixed(0)+"/100";
}

/* ── QUICK STATS ─────────────────────────────────── */
function renderQuickStats() {
  const el=document.getElementById("quickStatsList"); if(!el)return;
  const inc=sumIncome(), exp=sumExpense(), bal=sumBalance(), mTx=getThisMonthTx();
  el.innerHTML=`<div class="qs-row"><span class="qs-lbl">Total Income</span><span class="qs-val" style="color:var(--income)">${fmt(inc)}</span></div><div class="qs-row"><span class="qs-lbl">Total Expenses</span><span class="qs-val" style="color:var(--danger)">${fmt(exp)}</span></div><div class="qs-row"><span class="qs-lbl">Net Balance</span><span class="qs-val" style="color:${bal>=0?"var(--income)":"var(--danger)"}">${fmt(bal)}</span></div><div class="qs-row"><span class="qs-lbl">This Month</span><span class="qs-val">${fmt(sumBalance(mTx))}</span></div><div class="qs-row"><span class="qs-lbl">Transactions</span><span class="qs-val">${transactions.length}</span></div>`;
}

/* ── ADD ENTRY ───────────────────────────────────── */
function setupForm() {
  document.querySelectorAll(".type-btn").forEach(btn=>{
    btn.addEventListener("click",()=>{
      selectedType=btn.dataset.type;
      document.querySelectorAll(".type-btn").forEach(b=>b.classList.remove("active")); btn.classList.add("active");
      const slider=document.getElementById("typeSlider"); if(slider)slider.classList.toggle("expense-side",selectedType==="expense");
      const prefix=document.getElementById("amtPrefix"); if(prefix)prefix.style.color=selectedType==="income"?"var(--income)":"var(--danger)";
      const sb=document.getElementById("submitBtn"); if(sb)sb.className="submit-btn "+(selectedType==="income"?"income":"expense")+"-mode";
      setText("submitLabel","Add "+(selectedType==="income"?"Income":"Expense"));
    });
  });
  const dateEl=document.getElementById("txDate"); if(dateEl){dateEl.value=todayISO();dateEl.max=todayISO();}
  const recToggle=document.getElementById("txRecurring");
  if(recToggle) recToggle.addEventListener("change",()=>{ const f=document.getElementById("txFreq"); if(f)f.style.display=recToggle.checked?"":"none"; });
  document.getElementById("submitBtn")?.addEventListener("click", handleAddEntry);
  ["txDesc","txAmount"].forEach(id=>{ document.getElementById(id)?.addEventListener("keydown",e=>{if(e.key==="Enter")handleAddEntry();}); });
}

async function handleAddEntry() {
  const desc=(document.getElementById("txDesc")?.value||"").trim();
  const amount=parseFloat(document.getElementById("txAmount")?.value||"0");
  const date=document.getElementById("txDate")?.value||"";
  const category=document.getElementById("txCat")?.value||"General";
  const notes=(document.getElementById("txNotes")?.value||"").trim();
  const isRec=document.getElementById("txRecurring")?.checked||false;
  const recurFreq=document.getElementById("txFreq")?.value||"monthly";
  const errEl=document.getElementById("formError");
  if(!desc){showFormError("Please enter a description.");return;}
  if(!amount||isNaN(amount)||amount<=0){showFormError("Enter a valid amount greater than 0.");return;}
  if(!date){showFormError("Please select a date.");return;}
  if(errEl)errEl.textContent="";
  // Loading state
  const btn=document.getElementById("submitBtn"), sp=document.getElementById("submitSpinner"), lbl=document.getElementById("submitLabel");
  if(btn)btn.disabled=true; if(sp)sp.style.display="inline-block"; if(lbl)lbl.style.opacity="0.5";
  try {
    const tx={ id:uid(), desc, amount:parseFloat(amount.toFixed(2)), type:selectedType, category, date, notes, recurring:isRec, recurFreq };
    await saveTx(tx);
    transactions=[tx,...transactions];
    if(isRec){
      const r={ id:uid(), desc, amount:tx.amount, type:selectedType, category, recurFreq, lastApplied:date, notes };
      await saveRecurringFS(r);
      recurringTx=[r,...recurringTx];
    }
    checkBudgetAlert(tx);
    pushNotif(`${selectedType==="income"?"💚":"🔴"} ${desc} — ${fmt(tx.amount)}`,"info");
    resetForm();
    showToast(`${selectedType==="income"?"Income":"Expense"} added!`,"success");
    switchView("dashboard");
  } catch(e) { showFormError("Failed to save. Check your connection."); console.error(e); }
  finally { if(btn)btn.disabled=false; if(sp)sp.style.display="none"; if(lbl)lbl.style.opacity="1"; }
}

function checkBudgetAlert(tx) {
  if(tx.type!=="expense")return;
  const budget=budgets.find(b=>b.category===tx.category); if(!budget)return;
  const spent=getThisMonthTx().filter(t=>t.type==="expense"&&t.category===tx.category).reduce((s,t)=>s+t.amount,0);
  const pct=(spent/budget.limit)*100;
  if(pct>=100) showToast(`🚨 Over budget for ${tx.category}!`,"error");
  else if(pct>=80) showToast(`⚠️ ${pct.toFixed(0)}% of ${tx.category} budget used`,"warn");
}

function showFormError(msg) {
  const el=document.getElementById("formError"); if(!el)return;
  el.textContent=msg; el.style.animation="none";
  requestAnimationFrame(()=>{el.style.animation="";});
}

function resetForm() {
  ["txDesc","txAmount","txNotes"].forEach(id=>{const e=document.getElementById(id);if(e)e.value="";});
  const de=document.getElementById("txDate"); if(de)de.value=todayISO();
  const ce=document.getElementById("txCat"); if(ce)ce.value="General";
  const re=document.getElementById("txRecurring"); if(re)re.checked=false;
  const fe=document.getElementById("txFreq"); if(fe)fe.style.display="none";
  selectedType="income";
  document.querySelectorAll(".type-btn").forEach(b=>b.classList.toggle("active",b.dataset.type==="income"));
  const sl=document.getElementById("typeSlider"); if(sl)sl.classList.remove("expense-side");
  const sb=document.getElementById("submitBtn"); if(sb)sb.className="submit-btn income-mode";
  setText("submitLabel","Add Income");
  const pe=document.getElementById("amtPrefix"); if(pe)pe.style.color="";
}

/* ── DELETE ──────────────────────────────────────── */
function openDeleteModal(id,kind="tx"){ pendingDeleteId=id; pendingDeleteKind=kind; document.getElementById("deleteModal")?.classList.add("open"); }
function closeDeleteModal(){ pendingDeleteId=null; document.getElementById("deleteModal")?.classList.remove("open"); }
async function confirmDelete() {
  if(!pendingDeleteId)return;
  const doDelete=async ()=>{
    try {
      if(pendingDeleteKind==="tx"){
        await deleteTxFS(pendingDeleteId);
        transactions=transactions.filter(t=>t.id!==pendingDeleteId);
      } else if(pendingDeleteKind==="recurring"){
        await deleteRecurringFS(pendingDeleteId);
        recurringTx=recurringTx.filter(r=>r.id!==pendingDeleteId);
      } else if(pendingDeleteKind==="budget"){
        await deleteBudgetFS(pendingDeleteId);
        budgets=budgets.filter(b=>b.id!==pendingDeleteId);
      } else if(pendingDeleteKind==="goal"){
        await deleteGoalFS(pendingDeleteId);
        goals=goals.filter(g=>g.id!==pendingDeleteId);
      }
      renderCurrentView();
      closeDeleteModal();
      showToast("Deleted successfully","info");
    } catch(e){ showToast("Delete failed. Try again.","error"); closeDeleteModal(); }
  };
  const item=document.querySelector(`.tx-item[data-id="${pendingDeleteId}"]`);
  if(item){item.classList.add("tx-out");setTimeout(doDelete,240);}else doDelete();
}

/* ── BULK DELETE ─────────────────────────────────── */
function updateBulkBar(){
  const bar=document.getElementById("txBulkBar"); if(!bar)return;
  if(selectedTxIds.size>0){bar.style.display="flex";setText("txBulkCount",`${selectedTxIds.size} selected`);}
  else bar.style.display="none";
}

/* ── BUDGETS ─────────────────────────────────────── */
function openBudgetModal(){ document.getElementById("budgetModal")?.classList.add("open"); document.getElementById("budgetLimit").value=""; }
function closeBudgetModal(){ document.getElementById("budgetModal")?.classList.remove("open"); }
async function saveBudgetEntry(){
  const cat=document.getElementById("budgetCat")?.value;
  const limit=parseFloat(document.getElementById("budgetLimit")?.value||"0");
  if(!limit||limit<=0){showToast("Enter a valid limit","error");return;}
  try {
    const b={ id:uid(), category:cat, limit:parseFloat(limit.toFixed(2)) };
    budgets=budgets.filter(b=>b.category!==cat); // replace if exists
    budgets.push(b);
    await saveBudgetFS(b);
    closeBudgetModal(); renderBudgets(); renderBudgetAlerts("dashBudgetAlerts");
    showToast(`Budget set for ${cat}!`,"success");
    pushNotif(`💰 Budget: ${cat} — ${fmt(limit)}/month`,"info");
  } catch(e){ showToast("Failed to save budget","error"); }
}

/* ── GOALS ───────────────────────────────────────── */
function openGoalModal(){ document.getElementById("goalModal")?.classList.add("open"); }
function closeGoalModal(){ document.getElementById("goalModal")?.classList.remove("open"); }
async function saveGoalEntry(){
  const name=(document.getElementById("goalName")?.value||"").trim();
  const target=parseFloat(document.getElementById("goalTarget")?.value||"0");
  const deadline=document.getElementById("goalDeadline")?.value||"";
  const emoji=document.getElementById("goalEmoji")?.value||"🎯";
  if(!name){showToast("Enter a goal name","error");return;}
  if(!target||target<=0){showToast("Enter a valid target","error");return;}
  try {
    const g={ id:uid(), name, target:parseFloat(target.toFixed(2)), saved:0, deadline, emoji };
    goals.push(g);
    await saveGoalFS(g);
    closeGoalModal(); renderGoals();
    showToast(`Goal "${name}" created!`,"success");
    pushNotif(`🎯 New goal: ${name} — ${fmt(target)}`,"info");
  } catch(e){ showToast("Failed to save goal","error"); }
}

/* ── RECURRING AUTO-APPLY ────────────────────────── */
async function applyRecurring(){
  const today=todayISO(); let applied=0;
  for(const r of recurringTx){
    if(!r.lastApplied)continue;
    const last=new Date(r.lastApplied+"T00:00:00"), now=new Date(today+"T00:00:00");
    if(last>=now)continue;
    let should=false;
    if(r.recurFreq==="daily")should=true;
    else if(r.recurFreq==="weekly"){ const diff=(now-last)/(1000*60*60*24); should=diff>=7; }
    else if(r.recurFreq==="monthly"){ should=now.getMonth()!==last.getMonth()||now.getFullYear()!==last.getFullYear(); }
    if(!should)continue;
    const tx={ id:uid(), desc:r.desc, amount:r.amount, type:r.type, category:r.category, date:today, notes:r.notes||"", recurring:true, recurFreq:r.recurFreq };
    try {
      await saveTx(tx);
      transactions=[tx,...transactions];
      r.lastApplied=today;
      await saveRecurringFS(r);
      applied++;
    } catch(e){}
  }
  if(applied>0) showToast(`${applied} recurring transaction${applied>1?"s":""} applied!`,"info");
}

/* ── CSV EXPORT ──────────────────────────────────── */
function exportCSV(){
  if(!transactions.length){showToast("No transactions to export","info");return;}
  const headers=["Date","Description","Type","Category","Amount","Notes","Recurring","Frequency"];
  const rows=transactions.map(t=>[t.date,`"${(t.desc||"").replace(/"/g,'""')}"`,t.type,t.category,t.amount.toFixed(2),`"${(t.notes||"").replace(/"/g,'""')}"`,t.recurring?"Yes":"No",t.recurFreq||""]);
  const csv=[headers,...rows].map(r=>r.join(",")).join("\n");
  const blob=new Blob(["\uFEFF"+csv],{type:"text/csv;charset=utf-8;"});
  const url=URL.createObjectURL(blob), a=document.createElement("a");
  a.href=url; a.download=`flowt_export_${todayISO()}.csv`;
  document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
  showToast("CSV exported!","success");
}

/* ── REPORTS ─────────────────────────────────────── */
function generateMonthlyReport(){
  const monthTx=getThisMonthTx(), inc=sumIncome(monthTx), exp=sumExpense(monthTx), bal=sumBalance(monthTx);
  const bd=getCatBreakdown(monthTx);
  const now=new Date();
  const preview=document.getElementById("reportPreview"); if(!preview)return;
  setText("reportPreviewTitle",`Monthly Report — ${now.toLocaleDateString("en-IN",{month:"long",year:"numeric"})}`);
  const body=document.getElementById("reportPreviewBody"); if(!body)return;
  body.innerHTML=`<table class="report-table"><tr><th>Metric</th><th>Amount</th></tr><tr><td>Total Income</td><td style="color:var(--income)">${fmt(inc)}</td></tr><tr><td>Total Expenses</td><td style="color:var(--danger)">${fmt(exp)}</td></tr><tr><td>Net Balance</td><td style="color:${bal>=0?"var(--income)":"var(--danger)"}">${fmt(bal)}</td></tr><tr><td>Transactions</td><td>${monthTx.length}</td></tr><tr class="total-row"><td>Savings Rate</td><td>${inc>0?((bal/inc)*100).toFixed(1)+"%":"—"}</td></tr></table><br/><table class="report-table"><tr><th>Category</th><th>Spent</th><th>% of Total</th></tr>${bd.map(c=>`<tr><td>${esc(c.name)}</td><td>${fmt(c.amount)}</td><td>${exp>0?((c.amount/exp)*100).toFixed(1)+"%":"—"}</td></tr>`).join("")}</table>`;
  preview.style.display="block";
}

function generateAnnualReport(){
  const now=new Date(); const yearTx=transactions.filter(t=>new Date(t.date+"T00:00:00").getFullYear()===now.getFullYear());
  const inc=sumIncome(yearTx), exp=sumExpense(yearTx), bal=sumBalance(yearTx);
  const trend=getMonthlyTrend(12);
  const preview=document.getElementById("reportPreview"); if(!preview)return;
  setText("reportPreviewTitle",`Annual Report — ${now.getFullYear()}`);
  const body=document.getElementById("reportPreviewBody"); if(!body)return;
  body.innerHTML=`<table class="report-table"><tr><th>Year ${now.getFullYear()}</th><th>Amount</th></tr><tr><td>Total Income</td><td style="color:var(--income)">${fmt(inc)}</td></tr><tr><td>Total Expenses</td><td style="color:var(--danger)">${fmt(exp)}</td></tr><tr><td>Net Savings</td><td style="color:${bal>=0?"var(--income)":"var(--danger)"}">${fmt(bal)}</td></tr><tr><td>Transactions</td><td>${yearTx.length}</td></tr><tr class="total-row"><td>Savings Rate</td><td>${inc>0?((bal/inc)*100).toFixed(1)+"%":"—"}</td></tr></table><br/><table class="report-table"><tr><th>Month</th><th>Income</th><th>Expense</th><th>Balance</th></tr>${trend.map(m=>`<tr><td>${m.label}</td><td style="color:var(--income)">${fmt(m.income)}</td><td style="color:var(--danger)">${fmt(m.expense)}</td><td style="color:${m.income-m.expense>=0?"var(--income)":"var(--danger)"}">${fmt(m.income-m.expense)}</td></tr>`).join("")}</table>`;
  preview.style.display="block";
}

function generateCategoryReport(){
  const bd=getCatBreakdown(), total=bd.reduce((s,c)=>s+c.amount,0);
  const preview=document.getElementById("reportPreview"); if(!preview)return;
  setText("reportPreviewTitle","Category Spending Report");
  const body=document.getElementById("reportPreviewBody"); if(!body)return;
  body.innerHTML=`<table class="report-table"><tr><th>Category</th><th>Amount</th><th>% of Total</th><th>Budget</th><th>Status</th></tr>${bd.map(c=>{const bud=budgets.find(b=>b.category===c.name);const p=total>0?(c.amount/total*100).toFixed(1)+"%":"—";const bs=bud?(c.amount>bud.limit?`🚨 Over ${fmt(bud.limit)}`:`✅ ${fmt(bud.limit)}`):"No budget";return `<tr><td>${esc(c.name)}</td><td>${fmt(c.amount)}</td><td>${p}</td><td>${bud?fmt(bud.limit):"—"}</td><td>${bs}</td></tr>`;}).join("")}<tr class="total-row"><td>Total</td><td>${fmt(total)}</td><td>100%</td><td>—</td><td>—</td></tr></table>`;
  preview.style.display="block";
}

/* ── NOTIFICATIONS ───────────────────────────────── */
function pushNotif(msg, type="info"){
  notifications.unshift({id:uid(), msg, type, time:new Date().toLocaleTimeString("en-IN",{hour:"2-digit",minute:"2-digit"})});
  if(notifications.length>20) notifications.pop();
  const dot=document.getElementById("notifDot"); if(dot)dot.style.display="block";
  renderNotifList();
}
function renderNotifList(){
  const el=document.getElementById("notifList"); if(!el)return;
  if(!notifications.length){el.innerHTML='<div class="notif-empty">All caught up! 🎉</div>';return;}
  const cols={success:"#10B981",error:"#EF4444",info:"#8B5CF6",warn:"#F59E0B"};
  el.innerHTML=notifications.map(n=>`<div class="notif-item"><div class="notif-item-dot" style="background:${cols[n.type]||"#8B5CF6"}"></div><div><div class="notif-item-msg">${esc(n.msg)}</div><div class="notif-item-time">${n.time}</div></div></div>`).join("");
}

/* ── GLOBAL SEARCH ───────────────────────────────── */
function openSearch(){ document.getElementById("searchOverlay")?.classList.add("open"); document.getElementById("globalSearchInput")?.focus(); }
function closeSearch(){
  document.getElementById("searchOverlay")?.classList.remove("open");
  const el=document.getElementById("globalSearchInput"); if(el)el.value="";
  const r=document.getElementById("globalSearchResults"); if(r)r.innerHTML='<div class="search-hint">Start typing to search…</div>';
}
function doGlobalSearch(q){
  const el=document.getElementById("globalSearchResults"); if(!el)return;
  if(!q.trim()){el.innerHTML='<div class="search-hint">Start typing to search…</div>';return;}
  const results=transactions.filter(t=>t.desc.toLowerCase().includes(q.toLowerCase())||t.category.toLowerCase().includes(q.toLowerCase())||(t.notes||"").toLowerCase().includes(q.toLowerCase())).slice(0,10);
  if(!results.length){el.innerHTML=`<div class="search-no-results">No results for "${esc(q)}"</div>`;return;}
  el.innerHTML=results.map(t=>`<div class="search-result-item" data-id="${t.id}"><div class="sr-dot" style="background:${t.type==="income"?"var(--income)":"var(--danger)"}"></div><div class="sr-info"><div class="sr-desc">${esc(t.desc)}</div><div class="sr-meta">${esc(t.category)} · ${fmtDate(t.date)}</div></div><div class="sr-amt ${t.type}">${t.type==="income"?"+":"−"}${fmt(t.amount)}</div></div>`).join("");
  el.querySelectorAll(".search-result-item").forEach(item=>{
    item.addEventListener("click",()=>{ closeSearch(); switchView("transactions"); setTimeout(()=>{ const el=document.querySelector(`.tx-item[data-id="${item.dataset.id}"]`); if(el){el.scrollIntoView({behavior:"smooth",block:"center"});el.style.boxShadow="0 0 0 2px var(--primary)";setTimeout(()=>el.style.boxShadow="",1500);} },300); });
  });
}

/* ── SETTINGS ────────────────────────────────────── */
function setupSettingsTabs(){
  document.querySelectorAll(".stab-btn").forEach(btn=>{
    btn.addEventListener("click",()=>{
      document.querySelectorAll(".stab-btn").forEach(b=>b.classList.remove("active")); btn.classList.add("active");
      document.querySelectorAll(".stab").forEach(t=>t.classList.remove("active"));
      document.getElementById("stab-"+btn.dataset.stab)?.classList.add("active");
    });
  });
  document.getElementById("saveProfileBtn")?.addEventListener("click",async ()=>{
    const name=document.getElementById("settingsName")?.value||userSettings.name;
    userSettings.name=name;
    try {
      await updateProfile(currentUser,{displayName:name});
      await saveSettings();
      updateProfileUI();
      showToast("Profile saved!","success");
    } catch(e){ showToast("Failed to save profile","error"); }
  });
  document.querySelectorAll(".theme-opt").forEach(o=>o.addEventListener("click",()=>setTheme(o.dataset.themeOpt)));
  document.querySelectorAll(".accent-dot").forEach(dot=>{
    dot.addEventListener("click",()=>{
      document.querySelectorAll(".accent-dot").forEach(d=>d.classList.remove("active")); dot.classList.add("active");
      document.documentElement.style.setProperty("--primary",dot.dataset.accent);
      document.documentElement.style.setProperty("--grad-brand",`linear-gradient(135deg,${dot.dataset.accent},#EC4899)`);
    });
  });
  document.getElementById("updatePasswordBtn")?.addEventListener("click",()=>showToast("Password update coming soon","info"));
  document.getElementById("settingsExportBtn")?.addEventListener("click",exportCSV);
  document.getElementById("settingsClearBtn")?.addEventListener("click",async ()=>{
    if(!confirm("Delete ALL your data from Firebase? This cannot be undone."))return;
    try {
      // Delete all subcollections
      for(const t of transactions) await deleteTxFS(t.id);
      for(const b of budgets)      await deleteBudgetFS(b.id);
      for(const r of recurringTx)  await deleteRecurringFS(r.id);
      for(const g of goals)        await deleteGoalFS(g.id);
      transactions=[]; budgets=[]; recurringTx=[]; goals=[];
      renderCurrentView(); showToast("All data cleared","info");
    } catch(e){ showToast("Failed to clear data","error"); }
  });
}

/* ── PROFILE UI ──────────────────────────────────── */
function updateProfileUI(){
  if(!currentUser)return;
  const name=currentUser.displayName||userSettings.name||currentUser.email?.split("@")[0]||"User";
  const email=currentUser.email||"";
  const initial=name[0]?.toUpperCase()||"U";
  ["sidebarAvatar","topbarAvatar","ppAvatar","settingsAvatar"].forEach(id=>{ const el=document.getElementById(id); if(el)el.textContent=initial; });
  setText("sidebarName", name);
  setText("ppName",      name);
  setText("ppEmail",     email);
  setText("sessionEmail",email);
  const sn=document.getElementById("settingsName"); if(sn)sn.value=name;
  const se=document.getElementById("settingsEmail"); if(se)se.value=email;
}

/* ── STORAGE SIZE ────────────────────────────────── */
function updateStorageSize(){
  const bytes=JSON.stringify(transactions).length + JSON.stringify(budgets).length + JSON.stringify(goals).length;
  const kb=(bytes/1024).toFixed(1);
  setText("storageVal", kb+" KB");
  const fill=document.getElementById("storageFill"); if(fill)fill.style.width=Math.min((bytes/51200)*100,100)+"%";
}

/* ── PANELS ──────────────────────────────────────── */
function closeAllPanels(){
  document.getElementById("notifPanel")?.classList.remove("open");
  document.getElementById("notifBackdrop")?.classList.remove("open");
  document.getElementById("profilePanel")?.classList.remove("open");
  document.getElementById("profileBackdrop")?.classList.remove("open");
}
function toggleNotifPanel(){
  const p=document.getElementById("notifPanel"), b=document.getElementById("notifBackdrop");
  const was=p?.classList.contains("open"); closeAllPanels();
  if(!was){p?.classList.add("open");b?.classList.add("open");renderNotifList();}
}
function toggleProfilePanel(){
  const p=document.getElementById("profilePanel"), b=document.getElementById("profileBackdrop");
  const was=p?.classList.contains("open"); closeAllPanels();
  if(!was){p?.classList.add("open");b?.classList.add("open");}
}

/* ── CALENDAR SETUP ──────────────────────────────── */
function setupCalendar(){
  const now=new Date(); calYear=now.getFullYear(); calMonth=now.getMonth();
  document.getElementById("calPrev")?.addEventListener("click",()=>{ calMonth--; if(calMonth<0){calMonth=11;calYear--;} renderCalendar(); });
  document.getElementById("calNext")?.addEventListener("click",()=>{ calMonth++; if(calMonth>11){calMonth=0;calYear++;} renderCalendar(); });
}

/* ── RENDER CURRENT VIEW ─────────────────────────── */
function renderCurrentView(){
  if(activeView==="dashboard")    renderDashboard();
  if(activeView==="analytics")    renderAnalytics();
  if(activeView==="transactions") renderTransactions();
  if(activeView==="calendar")     renderCalendar();
  if(activeView==="budgets")      renderBudgets();
  if(activeView==="goals")        renderGoals();
  if(activeView==="recurring")    renderRecurring();
  if(activeView==="insights")     renderInsights();
  updateStorageSize();
}

/* ── STAGGER ANIMATION ───────────────────────────── */
function staggerCards(){
  document.querySelectorAll(".stat-card,.hero-card").forEach((c,i)=>{
    c.style.opacity="0"; c.style.transform="translateY(18px)";
    setTimeout(()=>{ c.style.transition="opacity .4s ease,transform .45s cubic-bezier(0.22,1,0.36,1)"; c.style.opacity="1"; c.style.transform="translateY(0)"; },60+i*55);
  });
}

/* ── TOAST ───────────────────────────────────────── */
let toastTimer=null;
function showToast(msg, type="info"){
  const toast=document.getElementById("toast"), msgEl=document.getElementById("toastMsg");
  if(!toast||!msgEl)return;
  msgEl.textContent=msg; toast.className=`toast ${type} show`;
  clearTimeout(toastTimer); toastTimer=setTimeout(()=>toast.classList.remove("show"),3500);
}

/* ── APP EVENTS (set up after login) ─────────────── */
function setupAppEvents(){
  // Unified nav click
  document.addEventListener("click",e=>{
    const navBtn=e.target.closest("[data-view].nav-btn,[data-view].mnav-btn,[data-view].btn-primary,[data-view].see-all-btn,[data-view].topbar-add");
    if(navBtn){switchView(navBtn.dataset.view);return;}
    const txDel=e.target.closest(".tx-del[data-id]");
    if(txDel){e.stopPropagation();openDeleteModal(txDel.dataset.id,"tx");return;}
    const recDel=e.target.closest(".tx-del[data-recurring-id]");
    if(recDel){e.stopPropagation();openDeleteModal(recDel.dataset.recurringId,"recurring");return;}
    const budDel=e.target.closest(".budget-del[data-budget-id]");
    if(budDel){e.stopPropagation(); (async()=>{ try{ await deleteBudgetFS(budDel.dataset.budgetId); budgets=budgets.filter(b=>b.id!==budDel.dataset.budgetId); renderBudgets(); renderBudgetAlerts("dashBudgetAlerts"); showToast("Budget removed","info"); }catch(e){showToast("Failed","error");} })(); return;}
    const goalDel=e.target.closest(".goal-del[data-goal-id]");
    if(goalDel){e.stopPropagation();openDeleteModal(goalDel.dataset.goalId,"goal");return;}
    const goalContrib=e.target.closest(".goal-contrib-btn[data-goal-id]");
    if(goalContrib){
      const amt=parseFloat(prompt("Contribution amount (₹):")||"0");
      if(amt>0){const g=goals.find(g=>g.id===goalContrib.dataset.goalId); if(g){g.saved=(g.saved||0)+amt; saveGoalFS(g).then(()=>{renderGoals();showToast(`Added ${fmt(amt)} to "${g.name}"!`,"success");}).catch(()=>showToast("Failed to save","error"));}}
      return;
    }
    const cb=e.target.closest(".tx-checkbox[data-id]");
    if(cb){if(cb.checked)selectedTxIds.add(cb.dataset.id);else selectedTxIds.delete(cb.dataset.id);updateBulkBar();return;}
    if(e.target.closest("#profileCardBtn,#topbarAvatarBtn,#ppAvatar")){toggleProfilePanel();return;}
    if(e.target.closest("#notifBtn")){toggleNotifPanel();return;}
    if(e.target.closest("#topbarSearchBtn,#sidebarSearchBtn")){openSearch();return;}
    if(e.target.closest("#mobileMenuBtn")){const sb=document.getElementById("sidebar");if(sb){const o=sb.style.display==="flex";sb.style.display=o?"":"flex";sb.style.position=o?"":"fixed";sb.style.zIndex=o?"":"200";sb.style.height=o?"":"100vh";sb.style.top=o?"":"0";sb.style.left=o?"":"0";}return;}
  });

  // Auth sign out
  document.getElementById("ppSignOutBtn")?.addEventListener("click", handleSignOut);

  // Modals
  document.getElementById("deleteCancel")?.addEventListener("click",closeDeleteModal);
  document.getElementById("deleteConfirm")?.addEventListener("click",confirmDelete);
  document.getElementById("deleteModal")?.addEventListener("click",e=>{if(e.target===document.getElementById("deleteModal"))closeDeleteModal();});
  document.getElementById("budgetCancel")?.addEventListener("click",closeBudgetModal);
  document.getElementById("budgetConfirm")?.addEventListener("click",saveBudgetEntry);
  document.getElementById("budgetModal")?.addEventListener("click",e=>{if(e.target===document.getElementById("budgetModal"))closeBudgetModal();});
  document.getElementById("goalCancel")?.addEventListener("click",closeGoalModal);
  document.getElementById("goalConfirm")?.addEventListener("click",saveGoalEntry);
  document.getElementById("goalModal")?.addEventListener("click",e=>{if(e.target===document.getElementById("goalModal"))closeGoalModal();});
  document.getElementById("newBudgetBtn")?.addEventListener("click",openBudgetModal);
  document.getElementById("newGoalBtn")?.addEventListener("click",openGoalModal);

  // Backdrops
  document.getElementById("notifBackdrop")?.addEventListener("click",closeAllPanels);
  document.getElementById("profileBackdrop")?.addEventListener("click",closeAllPanels);

  // Notif clear
  document.getElementById("notifClear")?.addEventListener("click",()=>{notifications=[];renderNotifList();const d=document.getElementById("notifDot");if(d)d.style.display="none";});

  // Profile panel settings
  document.getElementById("ppSettingsBtn")?.addEventListener("click",()=>{closeAllPanels();switchView("settings");});

  // Search
  document.getElementById("globalSearchInput")?.addEventListener("input",e=>doGlobalSearch(e.target.value));
  document.getElementById("searchOverlay")?.addEventListener("click",e=>{if(e.target===document.getElementById("searchOverlay"))closeSearch();});

  // Keyboard
  document.addEventListener("keydown",e=>{
    if(e.key==="Escape"){closeDeleteModal();closeBudgetModal();closeGoalModal();closeSearch();closeAllPanels();}
    if((e.metaKey||e.ctrlKey)&&e.key==="k"){e.preventDefault();openSearch();}
  });

  // Tx filters
  document.querySelectorAll(".filter-chip").forEach(btn=>btn.addEventListener("click",()=>{
    txFilter=btn.dataset.filter;
    document.querySelectorAll(".filter-chip").forEach(b=>b.classList.remove("active")); btn.classList.add("active");
    renderTransactions();
  }));
  document.getElementById("txSearchInput")?.addEventListener("input",e=>{txSearch=e.target.value;renderTransactions();});
  document.getElementById("txSort")?.addEventListener("change",e=>{txSort=e.target.value;renderTransactions();});
  document.getElementById("txDateFrom")?.addEventListener("change",e=>{txDateFrom=e.target.value;renderTransactions();});
  document.getElementById("txDateTo")?.addEventListener("change",e=>{txDateTo=e.target.value;renderTransactions();});

  // Bulk
  document.getElementById("txBulkDelete")?.addEventListener("click",async ()=>{
    if(!selectedTxIds.size)return;
    if(!confirm(`Delete ${selectedTxIds.size} transactions?`))return;
    try{
      for(const id of selectedTxIds) await deleteTxFS(id);
      transactions=transactions.filter(t=>!selectedTxIds.has(t.id));
      selectedTxIds.clear(); updateBulkBar(); renderTransactions();
      showToast("Selected transactions deleted","info");
    }catch(e){showToast("Delete failed","error");}
  });
  document.getElementById("txBulkDeselect")?.addEventListener("click",()=>{selectedTxIds.clear();updateBulkBar();renderTransactions();});

  // Analytics period
  document.getElementById("analyticsPeriod")?.addEventListener("change",e=>{analyticsPeriod=e.target.value;renderAnalytics();});

  // Reports
  document.getElementById("exportMonthlyBtn")?.addEventListener("click",generateMonthlyReport);
  document.getElementById("exportAnnualBtn")?.addEventListener("click",generateAnnualReport);
  document.getElementById("exportCSVBtn")?.addEventListener("click",exportCSV);
  document.getElementById("exportCategoryBtn")?.addEventListener("click",generateCategoryReport);
  document.getElementById("reportClose")?.addEventListener("click",()=>{const p=document.getElementById("reportPreview");if(p)p.style.display="none";});

  // Sidebar collapse
  document.getElementById("sidebarCollapseBtn")?.addEventListener("click",()=>document.getElementById("appShell")?.classList.toggle("collapsed"));

  // Settings
  setupSettingsTabs();
  setupForm();
  setupCalendar();
}

/* ── AUTH EVENTS (always set up on load) ─────────── */
function setupAuthEvents(){
  document.getElementById("loginBtn")?.addEventListener("click",handleLogin);
  document.getElementById("signupBtn")?.addEventListener("click",handleSignup);
  document.getElementById("forgotBtn")?.addEventListener("click",handleForgotPassword);
  document.getElementById("googleSignInBtn")?.addEventListener("click",handleGoogleAuth);
  document.getElementById("googleSignUpBtn")?.addEventListener("click",handleGoogleAuth);
  document.getElementById("loginTab")?.addEventListener("click",showLogin);
  document.getElementById("signupTab")?.addEventListener("click",showSignup);
  // Enter key on auth fields
  document.getElementById("loginPassword")?.addEventListener("keydown",e=>{if(e.key==="Enter")handleLogin();});
  document.getElementById("signupConfirm")?.addEventListener("keydown",e=>{if(e.key==="Enter")handleSignup();});
  document.getElementById("forgotEmail")?.addEventListener("keydown",e=>{if(e.key==="Enter")handleForgotPassword();});
}

/* ─────────────────────────────────────────────────
   BOOT
───────────────────────────────────────────────── */
document.addEventListener("DOMContentLoaded",()=>{
  initTheme();
  setupAuthEvents();
  initAuth(); // This starts onAuthStateChanged listener
});

// Expose for HTML onclick (forgot/tabs)
window.showLogin  = showLogin;
window.showSignup = showSignup;
window.showForgot = showForgot;
window.showToast  = showToast;
