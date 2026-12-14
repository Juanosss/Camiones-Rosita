// =====================================================
// Camiones Rosita — Flota, Turnos 14x7 (T/B), Pasajes y PDF
// =====================================================

const DB_NAME = 'CamionesRositaV2';
const DB_VERSION = 1;
const SETTINGS_KEY = 'camiones_rosita_v2_settings';
const CALENDAR_KEY = 'camiones_rosita_calendar_v1';

const DEFAULT_FIREBASE_CONFIG = {
  apiKey: "AIzaSyBrpGugyiTSzJvfmFS1X-h8BTM15RZuldg",
  authDomain: "camiones-rosita.firebaseapp.com",
  databaseURL: "https://camiones-rosita-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "camiones-rosita",
  storageBucket: "camiones-rosita.firebasestorage.app",
  messagingSenderId: "395897839123",
  appId: "1:395897839123:web:d8697d3b46949f420969e6",
  measurementId: "G-4NRHGLJ8NZ"
};

const ALL_GROUPS = ['Grupo 1', 'Grupo 2', 'Grupo 3', 'Tocopilla'];

const DEFAULT_SETTINGS = {
  // PIN legacy (fallback si no hay Auth)
  pinField: '1234',
  pinAdmin: '9999',
  authEmail: '',
  firebaseConfig: JSON.stringify(DEFAULT_FIREBASE_CONFIG),
  groupShifts: {
    'Grupo 1': 'En Faena (14d)',
    'Grupo 2': 'De Bajada (7d)',
    'Grupo 3': 'En Faena (14d)',
    'Tocopilla': 'En Faena (14d)'
  },
  // Mapeo de usuarios Auth -> rol/grupo/faena
  // Formato: 'email@dominio.cl': { role: 'admin'|'field', group: 'Grupo 1', faena: 'Chañaral' }
  userRoles: {}
};

let currentRole = null;
let currentUser = null; // { uid, email, role, group, faena }
let pendingDocs = {};
let pendingDocsPdf = {}; // copias comprimidas (imágenes) para incrustar en el PDF
let docsOwnerId = null;
let state = { drivers: [], trucks: [], flights: [] };

// ---------- Utilidades de Fechas y RUT ----------
function getSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      firebaseConfig: (parsed.firebaseConfig && parsed.firebaseConfig.trim())
        ? parsed.firebaseConfig
        : DEFAULT_SETTINGS.firebaseConfig,
      groupShifts: { ...DEFAULT_SETTINGS.groupShifts, ...(parsed.groupShifts || {}) }
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(s) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}

function getCalendarMap() {
  try {
    return JSON.parse(localStorage.getItem(CALENDAR_KEY) || '{}');
  } catch {
    return {};
  }
}

async function saveCalendarMap(map) {
  localStorage.setItem(CALENDAR_KEY, JSON.stringify(map));
  const cloud = getCloudDb();
  if (cloud) {
    await cloud.collection('cr_calendar').doc('main').set({ data: map });
  }
}

async function syncCalendarFromCloud() {
  const cloud = getCloudDb();
  if (!cloud) return;
  const doc = await cloud.collection('cr_calendar').doc('main').get();
  if (doc.exists && doc.data().data) {
    localStorage.setItem(CALENDAR_KEY, JSON.stringify(doc.data().data));
  }
}

let toastTimer = null;

function showToast(msg, options = {}) {
  const el = document.getElementById('toast');
  el.innerHTML = '';

  const text = document.createElement('span');
  text.className = 'toast-msg';
  text.textContent = msg;
  el.appendChild(text);

  if (typeof options.undo === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-undo';
    btn.textContent = options.undoLabel || 'Deshacer';
    btn.addEventListener('click', async () => {
      el.classList.remove('show');
      btn.disabled = true;
      try {
        await options.undo();
      } catch (err) {
        console.error(err);
        showToast('No se pudo deshacer el cambio');
      }
    });
    el.appendChild(btn);
  }

  el.classList.toggle('has-action', typeof options.undo === 'function');
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(
    () => el.classList.remove('show'),
    options.duration || (typeof options.undo === 'function' ? 8000 : 3200)
  );
}

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatDateCL(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return d && m && y ? `${d}/${m}/${y}` : iso;
}

function addMonthsISO(iso, months) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1 + months, d);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function daysUntil(iso) {
  if (!iso) return null;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const [y, m, d] = iso.split('-').map(Number);
  const target = new Date(y, m - 1, d);
  return Math.round((target - now) / (1000 * 60 * 60 * 24));
}

function expiryBadge(iso, labelPrefix = '') {
  if (!iso) return `<span class="badge badge-slate">${labelPrefix}Sin fecha</span>`;
  const days = daysUntil(iso);
  const dateStr = formatDateCL(iso);
  if (days < 0) return `<span class="badge badge-red">${labelPrefix}${dateStr} (Vencido)</span>`;
  if (days <= 30) return `<span class="badge badge-amber">${labelPrefix}${dateStr} (${days}d)</span>`;
  return `<span class="badge badge-green">${labelPrefix}${dateStr}</span>`;
}

function cleanRut(val) { return val.replace(/[^0-9kK]/g, '').toUpperCase(); }
function formatRut(val) {
  const c = cleanRut(val);
  if (c.length <= 1) return c;
  return `${c.slice(0, -1).replace(/\B(?=(\d{3})+(?!\d))/g, '.')}-${c.slice(-1)}`;
}
function validateRut(val) {
  const c = cleanRut(val);
  if (c.length < 7) return false;
  const body = c.slice(0, -1), dv = c.slice(-1);
  let sum = 0, mul = 2;
  for (let i = body.length - 1; i >= 0; i--) {
    sum += parseInt(body[i], 10) * mul;
    mul = mul === 7 ? 2 : mul + 1;
  }
  const res = 11 - (sum % 11);
  const exp = res === 11 ? '0' : res === 10 ? 'K' : String(res);
  return dv === exp;
}

function escapeHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function compressImage(file, maxW = 1200, quality = 0.75) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const ratio = Math.min(1, maxW / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * ratio);
        canvas.height = Math.round(img.height * ratio);
        const ctx = canvas.getContext('2d');
        // Mejor calidad de redimensionado
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// ---------- Nube (Firebase Firestore + Auth) + Respaldo Local (IndexedDB) ----------
let firestoreDb = null;
let authInstance = null;

function getCloudDb() {
  if (firestoreDb) return firestoreDb;
  if (typeof firebase === 'undefined') return null;
  const raw = (getSettings().firebaseConfig || '').trim();
  try {
    const cfg = raw ? JSON.parse(raw) : DEFAULT_FIREBASE_CONFIG;
    if (!firebase.apps.length) firebase.initializeApp(cfg);
    firestoreDb = firebase.firestore();
    // Inicializar Auth si no existe
    if (!authInstance && firebase.auth) {
      authInstance = firebase.auth();
    }
    return firestoreDb;
  } catch {
    return null;
  }
}

function getAuthInstance() {
  // Asegurar que Firebase esté inicializado
  getCloudDb();
  return authInstance;
}

// ---------- Firebase Storage (archivos y fotos) ----------
let storageService = null;

function getStorageService() {
  if (storageService) return storageService;
  if (typeof firebase === 'undefined' || !firebase.storage) return null;
  const raw = (getSettings().firebaseConfig || '').trim();
  try {
    const cfg = raw ? JSON.parse(raw) : DEFAULT_FIREBASE_CONFIG;
    if (!firebase.apps.length) firebase.initializeApp(cfg);
    storageService = firebase.storage();
    return storageService;
  } catch {
    return null;
  }
}

// Sube un archivo a Storage y devuelve su URL de descarga
async function uploadDocumentToStorage(file, key, ownerId) {
  const storage = getStorageService();
  if (!storage) throw new Error('Storage no disponible');
  const safeName = (file.name || 'archivo').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9._-]/g, '_');
  const path = `drivers/${ownerId || 'nuevo'}/${key}-${Date.now()}-${safeName}`;
  const ref = storage.ref(path);
  await ref.put(file);
  return await ref.getDownloadURL();
}

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      ['drivers', 'trucks', 'flights'].forEach((s) => {
        if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' });
      });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbPut(store, item) {
  const cloud = getCloudDb();
  if (cloud) {
    await cloud.collection(`cr_${store}`).doc(String(item.id)).set(item);
    return;
  }
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(item);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}

async function dbGetAll(store, filter = {}) {
  const cloud = getCloudDb();
  if (cloud) {
    let query = cloud.collection(`cr_${store}`);
    // Aplicar filtros según rol de usuario
    if (currentUser && currentUser.role === 'field') {
      if (store === 'drivers') {
        if (currentUser.group) query = query.where('group', '==', currentUser.group);
        else if (currentUser.faena) query = query.where('faena', '==', currentUser.faena);
      } else if (store === 'trucks') {
        if (currentUser.group) query = query.where('group', '==', currentUser.group);
        else if (currentUser.faena) query = query.where('faena', '==', currentUser.faena);
      } else if (store === 'flights') {
        if (currentUser.group) query = query.where('group', '==', currentUser.group);
      }
    }
    // Filtros adicionales pasados manualmente
    for (const [field, op, value] of (filter.where || [])) {
      query = query.where(field, op, value);
    }
    const snap = await query.get();
    return snap.docs.map(d => d.data());
  }
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).getAll();
    req.onsuccess = () => res(req.result || []);
    req.onerror = () => rej(req.error);
  });
}

async function dbDelete(store, id) {
  const cloud = getCloudDb();
  if (cloud) {
    await cloud.collection(`cr_${store}`).doc(String(id)).delete();
    return;
  }
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(id);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}

let flightsLoaded = false;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutos de caché local

// Clave de caché que incluye el contexto del usuario (para separar caché por grupo/faena)
function cacheKey(store) {
  if (currentUser && currentUser.role === 'field') {
    const ctx = currentUser.group || currentUser.faena || 'field';
    return `cr_cache_${store}_${ctx}`;
  }
  return `cr_cache_${store}_admin`;
}

// Caché simple en localStorage para evitar re-leer de Firestore en cada acción
function getCache(key) {
  try {
    const raw = localStorage.getItem(cacheKey(key));
    if (!raw) return null;
    const { data, ts } = JSON.parse(raw);
    if (Date.now() - ts > CACHE_TTL) return null;
    return data;
  } catch { return null; }
}
function setCache(key, data) {
  try { localStorage.setItem(cacheKey(key), JSON.stringify({ data, ts: Date.now() })); } catch {}
}
function clearCache(key) {
  try { localStorage.removeItem(cacheKey(key)); } catch {}
}
function clearAllCache() {
  ['drivers', 'trucks', 'flights', 'calendar'].forEach(k => {
    localStorage.removeItem(`cr_cache_${k}_admin`);
    if (currentUser?.role === 'field') {
      const ctx = currentUser.group || currentUser.faena || 'field';
      localStorage.removeItem(`cr_cache_${k}_${ctx}`);
    }
  });
}

// Carga los pasajes solo cuando se necesitan (pestaña Pasajes, importar, etc.)
async function loadFlightsIfNeeded(force = false) {
  if (flightsLoaded && !force) return;
  const cached = force ? null : getCache('flights');
  const flights = cached || await dbGetAll('flights');
  if (!cached) setCache('flights', flights);
  state.flights = flights.sort((a, b) => (b.outboundDate || '').localeCompare(a.outboundDate || ''));
  flightsLoaded = true;
  if (currentRole === 'admin') renderFlightsTable();
}

// Refresco selectivo por colección (evita leer todo si solo cambió una cosa)
async function refreshDrivers() {
  const cached = getCache('drivers');
  const drivers = cached || await dbGetAll('drivers');
  if (!cached) setCache('drivers', drivers);
  state.drivers = drivers.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  populateSelectors();
  if (currentRole === 'admin') renderDriversList();
  if (currentRole === 'field') renderFieldDrivers();
}

async function refreshTrucks() {
  const cached = getCache('trucks');
  const trucks = cached || await dbGetAll('trucks');
  if (!cached) setCache('trucks', trucks);
  state.trucks = trucks.sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')));
  populateSelectors();
  if (currentRole === 'admin') renderTrucksGrid();
  if (currentRole === 'field') renderFieldTrucks();
}

async function refreshCalendar() {
  await syncCalendarFromCloud();
}

async function refreshData(force = false) {
  const tasks = [];
  if (force || !getCache('drivers')) tasks.push(dbGetAll('drivers').then(d => { setCache('drivers', d); return d; }));
  else tasks.push(Promise.resolve(getCache('drivers')));
  if (force || !getCache('trucks')) tasks.push(dbGetAll('trucks').then(d => { setCache('trucks', d); return d; }));
  else tasks.push(Promise.resolve(getCache('trucks')));
  tasks.push(syncCalendarFromCloud());
  if (flightsLoaded || force) {
    if (force || !getCache('flights')) tasks.push(dbGetAll('flights').then(d => { setCache('flights', d); return d; }));
    else tasks.push(Promise.resolve(getCache('flights')));
  }
  const [drivers, trucks, , flights] = await Promise.all(tasks);
  state.drivers = drivers.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  state.trucks = trucks.sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')));
  if (flights) state.flights = flights.sort((a, b) => (b.outboundDate || '').localeCompare(a.outboundDate || ''));
  populateSelectors();
  if (currentRole === 'admin') renderAdminAll();
  if (currentRole === 'field') {
    renderFieldDrivers();
    renderFieldTrucks();
  }
}

// Invalidar caché de una colección tras escritura
function invalidateCache(store) {
  clearCache(store);
  if (store === 'flights') flightsLoaded = false;
}

function populateSelectors() {
  const truckOpts = `<option value="">Sin asignar / Por definir</option>` +
    state.trucks.map(t => `<option value="${t.id}">${escapeHtml(t.code)} (${escapeHtml(t.plate)})</option>`).join('');
  document.getElementById('drv-truck').innerHTML = truckOpts;
  document.getElementById('qm-truck').innerHTML = state.trucks.length
    ? state.trucks.map(t => `<option value="${t.id}">${escapeHtml(t.code)} (${escapeHtml(t.plate)})</option>`).join('')
    : '<option value="">Primero agrega camiones en Admin</option>';

  const drvOpts = state.drivers.length
    ? state.drivers.filter(d => d.opStatus !== 'inactive').map(d => `<option value="${d.id}">${escapeHtml(d.name)} (${d.group})</option>`).join('')
    : '<option value="">No hay choferes registrados</option>';
  document.getElementById('flt-driver').innerHTML = drvOpts;
}

// ---------- Navegación y Login ----------
function switchView(role, user = null) {
  currentRole = role;
  currentUser = user;
  document.getElementById('view-login').style.display = role ? 'none' : 'block';
  document.getElementById('view-field').style.display = role === 'field' ? 'block' : 'none';
  document.getElementById('view-admin').style.display = role === 'admin' ? 'block' : 'none';
  document.getElementById('topbar-actions').style.display = role ? 'flex' : 'none';

  const badge = document.getElementById('role-badge');
  if (role === 'field') {
    badge.textContent = `Encargado: ${user?.group || user?.faena || 'Terreno'}`;
    document.getElementById('qm-date').value = todayISO();
  } else if (role === 'admin') {
    badge.textContent = 'Administrador';
    const calMonth = document.getElementById('cal-month');
    if (!calMonth.value) calMonth.value = todayISO().slice(0, 7);
  }
  if (role) refreshData();
}

function showLoginError(msg) {
  const err = document.getElementById('login-error');
  const info = document.getElementById('login-info');
  info.style.display = 'none';
  err.textContent = msg;
  err.style.display = 'block';
}

function showLoginInfo(msg) {
  const err = document.getElementById('login-error');
  const info = document.getElementById('login-info');
  err.style.display = 'none';
  info.textContent = msg;
  info.style.display = 'block';
}

function clearLoginMessages() {
  document.getElementById('login-error').style.display = 'none';
  document.getElementById('login-info').style.display = 'none';
}

// Login con Firebase Auth (email/password)
document.getElementById('form-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  clearLoginMessages();
  const email = document.getElementById('login-email').value.trim().toLowerCase();
  const password = document.getElementById('login-password').value;
  if (!email || !password) return showLoginError('Ingresa correo y contraseña');

  const auth = getAuthInstance();
  if (!auth) return showLoginError('No se pudo conectar con el servicio de acceso.');

  try {
    const cred = await auth.signInWithEmailAndPassword(email, password);
    const user = cred.user;
    // Esperar a que se carguen los custom claims (puede tardar un poco)
    await new Promise(r => setTimeout(r, 500));
    const idTokenResult = await user.getIdTokenResult(true);
    const claims = idTokenResult.claims || {};
    const role = claims.admin === true ? 'admin' : (claims.groupAssigned ? 'field' : null);
    if (!role) return showLoginError('Tu cuenta no tiene permisos asignados. Contacta al admin.');

    const userData = {
      uid: user.uid,
      email: user.email,
      role,
      group: claims.groupAssigned || null,
      faena: claims.faenaAssigned || null
    };
    document.getElementById('login-email').value = '';
    document.getElementById('login-password').value = '';
    switchView(role, userData);
  } catch (err) {
    console.error(err);
    const code = err.code || '';
    if (code.includes('invalid-email')) showLoginError('El correo no tiene un formato válido.');
    else if (code.includes('user-disabled')) showLoginError('Esta cuenta está deshabilitada.');
    else if (code.includes('user-not-found') || code.includes('wrong-password') || code.includes('invalid-credential') || code.includes('invalid-login-credentials')) showLoginError('Correo o contraseña incorrectos.');
    else if (code.includes('too-many-requests')) showLoginError('Demasiados intentos. Espera unos minutos e inténtalo de nuevo.');
    else if (code.includes('network-request-failed')) showLoginError('Sin conexión. Revisa tu internet e inténtalo de nuevo.');
    else showLoginError(`Error: ${err.message}`);
  }
});

// Recuperar contraseña
document.getElementById('btn-forgot-password').addEventListener('click', async () => {
  const email = document.getElementById('login-email').value.trim().toLowerCase();
  if (!email) return showLoginError('Primero ingresa tu correo arriba.');
  const auth = getAuthInstance();
  if (!auth) return showLoginError('No hay conexión con Auth.');
  try {
    await auth.sendPasswordResetEmail(email);
    showLoginInfo(`Se envió un enlace de recuperación a ${email}.`);
  } catch (err) {
    if (err.code === 'auth/user-not-found') showLoginError('No existe una cuenta con ese correo.');
    else showLoginError(`No se pudo enviar: ${err.message}`);
  }
});

// Legacy PIN login (fallback)
document.getElementById('form-login-field').addEventListener('submit', (e) => {
  e.preventDefault();
  if (document.getElementById('pin-field').value.trim() === getSettings().pinField) {
    document.getElementById('pin-field').value = '';
    switchView('field', { role: 'field', group: 'Grupo 1', faena: 'Chañaral' });
  } else showToast('Clave incorrecta');
});

document.getElementById('form-login-admin').addEventListener('submit', (e) => {
  e.preventDefault();
  if (document.getElementById('pin-admin').value.trim() === getSettings().pinAdmin) {
    document.getElementById('pin-admin').value = '';
    switchView('admin', { role: 'admin' });
  } else showToast('Clave de administrador incorrecta');
});

document.getElementById('btn-logout').addEventListener('click', () => {
  const auth = getAuthInstance();
  if (auth) auth.signOut().catch(() => {});
  switchView(null);
});

// Auto-login si ya hay sesión activa
(async () => {
  const auth = getAuthInstance();
  if (auth) {
    auth.onAuthStateChanged(async (user) => {
      if (user && !currentRole) {
        try {
          await new Promise(r => setTimeout(r, 500));
          const idTokenResult = await user.getIdTokenResult(true);
          const claims = idTokenResult.claims || {};
          const role = claims.admin === true ? 'admin' : (claims.groupAssigned ? 'field' : null);
          if (role) {
            const userData = {
              uid: user.uid,
              email: user.email,
              role,
              group: claims.groupAssigned || null,
              faena: claims.faenaAssigned || null
            };
            switchView(role, userData);
          }
        } catch { /* ignorar, ir a login manual */ }
      } else if (!user && currentRole) {
        switchView(null);
      }
    });
  }
})();

// Tabs Terreno
document.querySelectorAll('[data-field-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-field-tab]').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const target = btn.dataset.fieldTab;
    ['new-driver', 'trucks', 'truck-maint'].forEach((t) => {
      document.getElementById(`field-tab-${t}`).style.display = t === target ? 'block' : 'none';
    });
  });
});

// Tabs Admin
function activateAdminTab(target) {
  document.querySelectorAll('[data-admin-tab]').forEach(b => {
    b.classList.toggle('active', b.dataset.adminTab === target);
  });
  ['overview', 'drivers', 'flights', 'trucks'].forEach((t) => {
    document.getElementById(`admin-tab-${t}`).style.display = t === target ? 'block' : 'none';
  });
  // Carga diferida de pasajes: solo se leen al abrir la pestaña
  if (target === 'flights') {
    const tbody = document.querySelector('#flights-table tbody');
    if (!flightsLoaded && tbody) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:22px;">Cargando pasajes…</td></tr>';
    }
    loadFlightsIfNeeded().catch((err) => {
      console.error(err);
      if (tbody) tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--red);padding:22px;">No se pudieron cargar los pasajes. Revisa la conexión.</td></tr>';
    });
  }
}

document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
  btn.addEventListener('click', () => activateAdminTab(btn.dataset.adminTab));
});

document.getElementById('btn-admin-new-driver').addEventListener('click', () => openAdminDriverForm(null));

document.querySelectorAll('#modal-driver-form [data-close-modal]').forEach((b) => {
  b.addEventListener('click', () => closeDriverForm());
});
document.querySelector('#modal-driver-form .modal-backdrop').addEventListener('click', () => closeDriverForm());

// ---------- Lógica Formulario Nuevo Chofer ----------
const rutInput = document.getElementById('drv-rut');
const rutFeedback = document.getElementById('rut-feedback');
rutInput.addEventListener('input', (e) => {
  e.target.value = formatRut(e.target.value);
  if (cleanRut(e.target.value).length >= 8) {
    const ok = validateRut(e.target.value);
    rutFeedback.textContent = ok ? 'RUT válido' : 'Dígito verificador no coincide';
    rutFeedback.className = `field-hint ${ok ? 'hint-ok' : 'hint-err'}`;
  } else rutFeedback.textContent = '';
});

const DOC_META = {
  idFront: ['🪪', 'Cédula (Frente)', 'image/*,application/pdf,.pdf,.doc,.docx,.xls,.xlsx,.heic,.heif,*/*'],
  idBack: ['🪪', 'Cédula (Reverso)', 'image/*,application/pdf,.pdf,.doc,.docx,.xls,.xlsx,.heic,.heif,*/*'],
  license: ['🚗', 'Licencia Conducir', 'image/*,application/pdf,.pdf,.doc,.docx,.xls,.xlsx,.heic,.heif,*/*'],
  background: ['📄', 'Cert. Antecedentes', 'image/*,application/pdf,.pdf,.doc,.docx,.xls,.xlsx,.heic,.heif,*/*'],
  drivingRecord: ['📑', 'Hoja de Vida Conductor', 'image/*,application/pdf,.pdf,.doc,.docx,.xls,.xlsx,.heic,.heif,*/*'],
  cv: ['📝', 'Currículum', 'image/*,application/pdf,.pdf,.doc,.docx,.xls,.xlsx,.heic,.heif,*/*'],
  psycho: ['🩺', 'Psicosensotécnico', 'image/*,application/pdf,.pdf,.doc,.docx,.xls,.xlsx,.heic,.heif,*/*']
};

// Detecta si el archivo es una imagen que podamos intentar comprimir
function isCompressibleImage(file) {
  return /^image\//.test(file.type || '') || /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i.test(file.name || '');
}

// Devuelve el HTML de vista previa de un documento ya guardado (imagen o archivo)
function docPreviewHtml(key, src) {
  const [emoji, label] = DOC_META[key] || ['📎', key];
  const str = String(src || '');
  const isHttp = /^https?:/i.test(str);
  const isDataImage = str.startsWith('data:image/');
  const fileName = isHttp ? str.split('?')[0] : '';
  const isImageUrl = isHttp && /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i.test(fileName);

  if (isDataImage || isImageUrl) {
    return `<img src="${str}" alt="${key}" />`;
  }
  let ext = 'ARCHIVO';
  if (isHttp) {
    ext = (fileName.split('.').pop() || 'archivo').toUpperCase();
  } else if (str.startsWith('data:')) {
    const mime = str.slice(5, str.indexOf(';')) || 'archivo';
    ext = /pdf/i.test(mime) ? 'PDF' : /word|doc/i.test(mime) ? 'DOC' : /sheet|excel|csv/i.test(mime) ? 'XLS' : 'ARCHIVO';
  } else if (str) {
    ext = (str.split('.').pop() || 'archivo').toUpperCase();
  }
  const icon = ext === 'PDF' ? '📄' : ext === 'DOC' || ext === 'DOCX' ? '📝' : /^XLS|CSV/.test(ext) ? '📊' : '📎';
  const link = isHttp ? `<a href="${str}" target="_blank" rel="noopener" style="font-size:11px;color:var(--primary);text-decoration:underline;">Abrir</a>` : '';
  return `<span class="photo-emoji">${icon}</span><strong>${label}</strong><span style="color:var(--green);font-size:11px;">${ext} adjunto ${link}</span>`;
}

// Límite Firestore: ~1 MB por documento (base64 ≈ +33%). Los PDFs se limitan a 450 KB.
const MAX_FILE_SIZE = 450 * 1024; // 450 KB para PDFs (base64 ocupa ~33% más)
const MAX_IMAGE_PRE_SIZE = 15 * 1024 * 1024; // 15 MB para imágenes originales (se comprimen)

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function processDocumentFile(file, key) {
  // 1) Intentar subir a Firebase Storage (alta resolución, sin límite de 1 MB)
  const storage = getStorageService();
  if (storage) {
    if (file.size > 25 * 1024 * 1024) {
      throw new Error('El archivo supera 25 MB. Comprime el PDF o usa una foto más liviana.');
    }
    try {
      return await uploadDocumentToStorage(file, key, docsOwnerId);
    } catch (err) {
      console.warn('No se pudo subir a Storage, se usará respaldo en Firestore:', err);
      showToast('Storage no disponible: el archivo se guardará comprimido en la base.', { duration: 5000 });
    }
  }

  // 2) Respaldo: guardar dentro de Firestore (comprimido / límite 1 MB)
  // Imágenes (JPG/PNG/WebP, etc.): se comprimen
  if (isCompressibleImage(file)) {
    if (file.size > MAX_IMAGE_PRE_SIZE) {
      throw new Error(`La imagen supera ${Math.round(MAX_IMAGE_PRE_SIZE/1024/1024)} MB. Usa una foto más ligera.`);
    }
    const isDocPhoto = ['idFront', 'idBack', 'license', 'psycho'].includes(key);
    try {
      if (isDocPhoto) {
        // Documentos: un poco más de resolución para que el texto siga legible
        return await compressImage(file, 1400, 0.78); // máx 1400px, calidad 78%
      }
      return await compressImage(file); // default 1200px, 75%
    } catch (e) {
      // Si el navegador no puede decodificar (p. ej. HEIC en Chrome), guardar el original si cabe
      if (file.size <= MAX_FILE_SIZE) return await readFileAsDataURL(file);
      throw new Error('No se pudo procesar la imagen en este dispositivo. Prueba con JPG/PNG o un PDF más liviano.');
    }
  }

  // PDF, Word, Excel, HEIC, etc.: no se pueden comprimir, validar tamaño
  if (file.size > MAX_FILE_SIZE) {
    throw new Error(`El archivo supera ${Math.round(MAX_FILE_SIZE/1024)} KB. Firestore no permite archivos tan grandes.`);
  }
  return await readFileAsDataURL(file);
}

document.querySelectorAll('.photo-slot').forEach((slot) => {
  const key = slot.dataset.slot;
  const input = document.getElementById(`photo-${key}`);
  const preview = document.getElementById(`preview-${key}`);
  const removeBtn = slot.querySelector('.btn-remove-photo');

  // Actualizar accept según DOC_META
  const meta = DOC_META[key];
  if (meta && meta[2]) input.accept = meta[2];

  slot.addEventListener('click', (e) => { if (e.target !== removeBtn) input.click(); });
  input.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      pendingDocs[key] = await processDocumentFile(file, key);
      if (isCompressibleImage(file)) {
        // Copia liviana adicional para que la foto sí aparezca en el PDF
        try {
          pendingDocsPdf[key] = await compressImage(file, 950, 0.68);
        } catch (e) {
          console.warn('No se pudo crear la copia para PDF:', e);
          delete pendingDocsPdf[key];
        }
        preview.innerHTML = `<img src="${pendingDocs[key]}" alt="${key}" />`;
      } else {
        delete pendingDocsPdf[key];
        // PDF, Word, Excel, etc.: mostrar nombre y tipo
        const ext = (file.name.split('.').pop() || 'archivo').toUpperCase();
        const icon = /pdf/i.test(ext) ? '📄' : /doc/i.test(ext) ? '📝' : /xls|csv/i.test(ext) ? '📊' : '📎';
        preview.innerHTML = `<span class="photo-emoji">${icon}</span><strong style="max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block;">${escapeHtml(file.name)}</strong><span style="color:var(--green);font-size:11px;">${escapeHtml(ext)} listo</span>`;
      }
      removeBtn.style.display = 'block';
    } catch (err) {
      input.value = '';
      showToast(`No se pudo adjuntar ${DOC_META[key]?.[1] || key}: ${err.message}`, {
        undo: () => { /* no-op, solo cierra el toast */ },
        undoLabel: 'Entendido',
        duration: 6000
      });
    }
  });
  removeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    delete pendingDocs[key];
    delete pendingDocsPdf[key];
    input.value = '';
    removeBtn.style.display = 'none';
    const [emoji, label] = DOC_META[key] || ['📎', key];
    preview.innerHTML = `<span class="photo-emoji">${emoji}</span><strong>${label}</strong><span>Subir archivo, foto o PDF</span>`;
  });

});

// ---------- Vista Terreno: Lista de Choferes + Nuevo/Editar ----------
let driverFormOpen = false;
let editingDriverId = null;

function parkDriverForm() {
  const form = document.getElementById('form-driver');
  const list = document.getElementById('field-drivers-list');
  if (form && list && form.parentElement === list) list.insertAdjacentElement('afterend', form);
}

function placeDriverForm() {
  const form = document.getElementById('form-driver');
  const list = document.getElementById('field-drivers-list');
  if (!form || !list) return;
  // Si el formulario está abierto en la ventana modal del admin, no moverlo.
  const modalBody = document.getElementById('modal-driver-form-body');
  if (modalBody && modalBody.contains(form)) return;
  if (editingDriverId) {
    const card = list.querySelector(`[data-driver-card="${CSS.escape(editingDriverId)}"]`);
    if (card) card.insertAdjacentElement('afterend', form);
    else list.prepend(form);
  } else {
    list.prepend(form);
  }
  form.style.display = 'block';
}

function renderFieldDrivers() {
  const container = document.getElementById('field-drivers-list');
  if (!container) return;
  parkDriverForm();
  const q = document.getElementById('field-driver-search').value.trim().toLowerCase();

  const list = state.drivers.filter((d) => {
    if (!q) return true;
    return `${d.name} ${d.rut} ${d.group} ${getTruckLabel(d.truckId)}`.toLowerCase().includes(q);
  });

  if (!list.length) {
    container.innerHTML = `<div class="card" style="padding:32px;text-align:center;color:var(--muted)">${q ? 'No hay choferes que coincidan con la búsqueda.' : 'Aún no hay choferes registrados. Usa "+ Ingresar Nuevo Chofer".'}</div>`;
    if (driverFormOpen) placeDriverForm();
    return;
  }

  container.innerHTML = list.map((d) => {
    const [opTxt, opCls] = OP_STATUS[d.opStatus] || OP_STATUS.working;
    const [auTxt, auCls] = AUTH_STATUS[d.authStatus] || AUTH_STATUS.pending;
    return `
      <div class="submission-card" data-driver-card="${escapeHtml(d.id)}">
        <div class="sub-main">
          <div class="sub-title-row">
            <strong>${escapeHtml(d.name)}</strong>
            <span class="badge ${auCls}">${auTxt}</span>
            <span class="badge ${opCls}">${opTxt}</span>
          </div>
          <div class="sub-meta">
            <span>🪪 ${escapeHtml(d.rut)}</span>
            <span>👥 ${escapeHtml(d.group || '—')}</span>
            <span>🚛 ${escapeHtml(getTruckLabel(d.truckId))}</span>
            ${statusRangeText(d) ? `<span>🗓️ ${escapeHtml(statusRangeText(d))}</span>` : ''}
          </div>
        </div>
        <div class="sub-actions">
          <button class="btn btn-outline btn-sm" data-field-edit="${d.id}">✏️ Editar</button>
        </div>
      </div>
    `;
  }).join('');

  if (driverFormOpen) placeDriverForm();
}

function resetDriverForm() {
  const form = document.getElementById('form-driver');
  form.reset();
  document.getElementById('drv-id').value = '';
  pendingDocs = {};
  pendingDocsPdf = {};
  docsOwnerId = crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
  rutFeedback.textContent = '';
  Object.entries(DOC_META).forEach(([key, [emoji, label]]) => {
    const input = document.getElementById(`photo-${key}`);
    const preview = document.getElementById(`preview-${key}`);
    const removeBtn = document.querySelector(`.photo-slot[data-slot="${key}"] .btn-remove-photo`);
    if (input) input.value = '';
    if (removeBtn) removeBtn.style.display = 'none';
    if (preview) preview.innerHTML = `<span class="photo-emoji">${emoji}</span><strong>${label}</strong><span>Subir archivo, foto o PDF</span>`;
  });
  document.getElementById('drv-status-section').style.display = 'none';
  document.getElementById('drv-op-status').value = 'working';
  document.getElementById('drv-auth-status').value = 'pending';
  document.getElementById('drv-status-dates').style.display = 'none';
  document.getElementById('drv-status-from').value = '';
  document.getElementById('drv-status-to').value = '';
}

function openDriverForm(drv = null) {
  resetDriverForm();
  driverFormOpen = true;
  editingDriverId = drv ? drv.id : null;
  if (drv) docsOwnerId = drv.id;
  const form = document.getElementById('form-driver');

  if (drv) {
    document.getElementById('drv-id').value = drv.id;
    document.getElementById('drv-name').value = drv.name || '';
    document.getElementById('drv-rut').value = drv.rut || '';
    document.getElementById('drv-phone').value = drv.phone || '';
    document.getElementById('drv-group').value = drv.group || 'Grupo 1';
    document.getElementById('drv-faena').value = drv.faena || 'Chañaral';
    document.getElementById('drv-license-exp').value = drv.licenseExpiry || '';
    document.getElementById('drv-contract-start').value = drv.contractStart || '';
    document.getElementById('drv-contract-end').value = drv.contractEnd || '';
    document.getElementById('drv-psycho-exp').value = drv.psychoExpiry || '';
    document.getElementById('drv-submitted-by').value = drv.submittedBy || '';
    document.getElementById('drv-notes').value = drv.notes || '';

    document.getElementById('drv-status-section').style.display = 'block';
    document.getElementById('drv-op-status').value = drv.opStatus || 'working';
    document.getElementById('drv-auth-status').value = drv.authStatus || 'pending';
    const needsDates = drv.opStatus === 'permit' || drv.opStatus === 'medical';
    document.getElementById('drv-status-dates').style.display = needsDates ? 'grid' : 'none';
    document.getElementById('drv-status-from').value = drv.statusFrom || '';
    document.getElementById('drv-status-to').value = drv.statusTo || '';

    // Precargar camión asignado (por si el selector aún no lo incluye)
    const truckSel = document.getElementById('drv-truck');
    if (drv.truckId && !truckSel.querySelector(`option[value="${CSS.escape(drv.truckId)}"]`)) {
      const t = state.trucks.find(x => x.id === drv.truckId);
      const opt = document.createElement('option');
      opt.value = drv.truckId;
      opt.textContent = t ? `${t.code} (${t.plate})` : 'Camión asignado';
      truckSel.appendChild(opt);
    }
    truckSel.value = drv.truckId || '';

    pendingDocs = { ...(drv.docs || {}) };
    pendingDocsPdf = { ...(drv.docsPdf || {}) };
    Object.entries(pendingDocs).forEach(([key, src]) => {
      const preview = document.getElementById(`preview-${key}`);
      const removeBtn = document.querySelector(`.photo-slot[data-slot="${key}"] .btn-remove-photo`);
      if (preview) preview.innerHTML = docPreviewHtml(key, src);
      if (removeBtn) removeBtn.style.display = 'block';
    });

    document.getElementById('form-driver-title').textContent = `Editar Conductor — ${drv.name}`;
    document.getElementById('drv-submit-btn').textContent = 'Guardar Cambios';
  } else {
    document.getElementById('form-driver-title').textContent = 'Ingreso de Nuevo Conductor';
    document.getElementById('drv-submit-btn').textContent = 'Guardar Ingreso para Autorización';
  }

  form.style.display = 'block';
  placeDriverForm();
  form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function closeDriverForm() {
  driverFormOpen = false;
  editingDriverId = null;
  const form = document.getElementById('form-driver');
  const fieldList = document.getElementById('field-drivers-list');
  const modalBody = document.getElementById('modal-driver-form-body');
  if (modalBody && modalBody.contains(form)) {
    if (fieldList) fieldList.insertAdjacentElement('afterend', form);
  } else {
    parkDriverForm();
  }
  form.style.display = 'none';
  resetDriverForm();
  const modal = document.getElementById('modal-driver-form');
  if (modal) modal.style.display = 'none';
}

document.getElementById('btn-field-new-driver').addEventListener('click', () => openDriverForm(null));
document.getElementById('btn-cancel-driver').addEventListener('click', closeDriverForm);
document.getElementById('field-driver-search').addEventListener('input', renderFieldDrivers);
document.getElementById('drv-op-status').addEventListener('change', () => {
  const show = document.getElementById('drv-op-status').value === 'permit' || document.getElementById('drv-op-status').value === 'medical';
  document.getElementById('drv-status-dates').style.display = show ? 'grid' : 'none';
});
document.getElementById('field-drivers-list').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-field-edit]');
  if (!btn) return;
  const drv = state.drivers.find(d => d.id === btn.dataset.fieldEdit);
  if (drv) openDriverForm(drv);
});

document.getElementById('form-driver').addEventListener('submit', async (e) => {
  e.preventDefault();
  const existingId = document.getElementById('drv-id').value;
  const existing = existingId ? state.drivers.find(d => d.id === existingId) : null;
  const opStatus = existing ? document.getElementById('drv-op-status').value : 'working';
  const needsDates = opStatus === 'permit' || opStatus === 'medical';
  const driver = {
    ...(existing || {}),
    id: existingId || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())),
    createdAt: existing ? existing.createdAt : Date.now(),
    name: document.getElementById('drv-name').value.trim(),
    rut: document.getElementById('drv-rut').value.trim(),
    phone: document.getElementById('drv-phone').value.trim(),
    group: document.getElementById('drv-group').value,
    truckId: document.getElementById('drv-truck').value,
    faena: document.getElementById('drv-faena').value.trim(),
    licenseExpiry: document.getElementById('drv-license-exp').value,
    contractStart: document.getElementById('drv-contract-start').value,
    contractEnd: document.getElementById('drv-contract-end').value,
    psychoExpiry: document.getElementById('drv-psycho-exp').value,
    submittedBy: document.getElementById('drv-submitted-by').value.trim(),
    notes: document.getElementById('drv-notes').value.trim(),
    docs: { ...pendingDocs },
    docsPdf: { ...pendingDocsPdf },
    authStatus: existing ? document.getElementById('drv-auth-status').value : 'pending',
    opStatus,
    statusFrom: needsDates ? document.getElementById('drv-status-from').value : '',
    statusTo: needsDates ? document.getElementById('drv-status-to').value : ''
  };
  // Verificar que el documento completo quepa en el límite de Firestore (~1 MB)
  const payloadBytes = new Blob([JSON.stringify(driver)]).size;
  if (payloadBytes > 950 * 1024) {
    showToast(
      `La ficha pesa ${Math.round(payloadBytes/1024)} KB y Firestore permite ~1.000 KB. ` +
      'Quita o reemplaza algún documento (sobre todo PDFs grandes) para poder guardar.',
      { undo: () => {}, undoLabel: 'Entendido', duration: 10000 }
    );
    return;
  }

  try {
    await dbPut('drivers', driver);
  } catch (err) {
    console.error('Error guardando chofer:', err);
    const msg = err.message?.includes('size') || err.message?.includes('quota') || err.message?.includes('too large')
      ? 'El documento supera el límite de Firestore (1 MB por campo). Reduce el tamaño de los PDFs/imágenes.'
      : `No se pudo guardar: ${err.message}`;
    showToast(msg, { undo: () => {}, undoLabel: 'Entendido', duration: 8000 });
    return;
  }
  closeDriverForm();
  invalidateCache('drivers');
  await refreshDrivers();
  showToast(
    existing ? `Ficha de ${driver.name} actualizada` : `Chofer ${driver.name} guardado y listo para PDF`,
    {
      undo: async () => {
        if (existing) await dbPut('drivers', existing);
        else await dbDelete('drivers', driver.id);
        invalidateCache('drivers');
        await refreshDrivers();
        showToast(existing ? 'Cambios revertidos' : 'Alta de chofer deshecha');
      }
    }
  );
});

document.getElementById('form-quick-maint').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('qm-truck').value;
  const trk = state.trucks.find(t => t.id === id);
  if (!trk) return;
  const before = JSON.parse(JSON.stringify(trk));
  trk.maintenances = trk.maintenances || [];
  trk.maintenances.unshift({
    date: document.getElementById('qm-date').value,
    description: document.getElementById('qm-desc').value.trim(),
    by: document.getElementById('qm-by').value.trim() || 'Encargado'
  });
  trk.maintenances.sort((a, b) => b.date.localeCompare(a.date));
  await dbPut('trucks', trk);
  document.getElementById('qm-desc').value = '';
  invalidateCache('trucks');
  await refreshTrucks();
  showToast(`Mantención registrada en ${trk.code}`, {
    undo: async () => {
      await dbPut('trucks', before);
      invalidateCache('trucks');
      await refreshTrucks();
      showToast('Mantención eliminada');
    }
  });
});

// ---------- Renderizado Panel Administrador ----------
const OP_STATUS = {
  working: ['✓ Trabajando', 'badge-green'],
  off: ['De bajada', 'badge-blue'],
  permit: ['Permiso', 'badge-amber'],
  medical: ['Lic. Médica', 'badge-red'],
  inactive: ['Inactivo', 'badge-slate']
};

const AUTH_STATUS = {
  pending: ['Pendiente envío', 'badge-amber'],
  sent: ['Enviado a autorizar', 'badge-blue'],
  authorized: ['Autorizado', 'badge-green']
};

function getTruckLabel(truckId) {
  const t = state.trucks.find(x => x.id === truckId);
  return t ? `${t.code} (${t.plate})` : 'Sin camión';
}

function statusRangeText(d) {
  if (!d || (d.opStatus !== 'permit' && d.opStatus !== 'medical')) return '';
  if (!d.statusFrom && !d.statusTo) return '';
  const from = d.statusFrom ? formatDateCL(d.statusFrom) : '—';
  const to = d.statusTo ? formatDateCL(d.statusTo) : '—';
  return `${from} → ${to}`;
}

function renderAdminAll() {
  renderAlertsAndGroups();
  renderShiftCalendar();
  renderOverviewTable();
  renderDriversList();
  if (flightsLoaded) renderFlightsTable();
  renderTrucksGrid();
  renderFieldTrucks();
}

function renderAlertsAndGroups() {
  const alerts = [];
  state.drivers.filter(d => d.opStatus !== 'inactive').forEach((d) => {
    const cDays = daysUntil(d.contractEnd);
    if (cDays !== null && cDays <= 30) {
      alerts.push(`📄 <strong>${escapeHtml(d.name)}</strong> (${d.group}): contrato ${cDays < 0 ? 'vencido' : `vence en ${cDays} días`} (${formatDateCL(d.contractEnd)}) — preparar carta anexo 6 meses.`);
    }
    const lDays = daysUntil(d.licenseExpiry);
    if (lDays !== null && lDays <= 30) {
      alerts.push(`🚗 <strong>${escapeHtml(d.name)}</strong>: licencia ${lDays < 0 ? 'vencida' : `vence en ${lDays} días`} (${formatDateCL(d.licenseExpiry)}).`);
    }
  });

  state.trucks.forEach((t) => {
    [['SOAP', t.soapExpiry], ['Permiso Circulación', t.permitExpiry], ['Revisión Técnica', t.rtExpiry]].forEach(([lbl, dt]) => {
      const days = daysUntil(dt);
      if (days !== null && days <= 30) {
        alerts.push(`🚛 <strong>${escapeHtml(t.code)} (${escapeHtml(t.plate)})</strong>: ${lbl} ${days < 0 ? 'vencido' : `vence en ${days} días`} (${formatDateCL(dt)}).`);
      }
    });
    const lastM = t.maintenances && t.maintenances[0];
    if (lastM) {
      const nextM = addMonthsISO(lastM.date, 2);
      const mDays = daysUntil(nextM);
      if (mDays !== null && mDays <= 14) {
        alerts.push(`🔧 <strong>${escapeHtml(t.code)}</strong>: mantención bimestral ${mDays < 0 ? 'atrasada' : `corresponde en ${mDays} días`} (${formatDateCL(nextM)}).`);
      }
    }
  });

  const box = document.getElementById('alerts-box');
  if (alerts.length > 0) {
    box.style.display = 'block';
    box.innerHTML = `<h4>⚠️ Alertas de Vencimientos y Mantenciones (${alerts.length})</h4><ul class="alerts-list">${alerts.map(a => `<li>${a}</li>`).join('')}</ul>`;
  } else {
    box.style.display = 'none';
  }

  const settings = getSettings();
  const grid = document.getElementById('groups-summary-grid');
  grid.innerHTML = ALL_GROUPS.map((g) => {
    const members = state.drivers.filter(d => d.group === g && d.opStatus !== 'inactive');
    const working = members.filter(d => d.opStatus === 'working').length;
    const off = members.filter(d => d.opStatus === 'off').length;
    const permit = members.filter(d => d.opStatus === 'permit' || d.opStatus === 'medical').length;
    const shift = settings.groupShifts[g] || 'En Faena (14d)';
    const shiftBadge = shift.includes('Faena') ? 'badge-green' : 'badge-blue';
    const sub = g === 'Tocopilla' ? 'Antofagasta' : 'Chañaral · 14x7';
    const targetCap = g === 'Tocopilla' ? '' : ' / 14';
    return `
      <div class="group-card">
        <div class="group-head">
          <div><h3>${g}</h3><small style="color:var(--muted);">${sub}</small></div>
          <span class="badge ${shiftBadge}">${shift}</span>
        </div>
        <div><strong>${members.length}${targetCap}</strong> choferes activos</div>
        <div class="group-counts">
          <span>✓ Trabajando: <strong>${working}</strong></span>
          <span>Bajada: <strong>${off}</strong></span>
          <span>Permiso/Lic: <strong>${permit}</strong></span>
        </div>
      </div>
    `;
  }).join('');
}

// ---------- Calendario de Turnos T / B ----------
function renderShiftCalendar() {
  const monthInput = document.getElementById('cal-month');
  const ym = monthInput.value || todayISO().slice(0, 7);
  monthInput.value = ym;
  const [year, month] = ym.split('-').map(Number);
  const daysInMonth = new Date(year, month, 0).getDate();
  const calMap = getCalendarMap();

  let html = `<table class="data-table cal-table"><thead><tr><th>Grupo / Faena</th>`;
  for (let d = 1; d <= daysInMonth; d++) html += `<th>${d}</th>`;
  html += `</tr></thead><tbody>`;

  ALL_GROUPS.forEach((g) => {
    const label = g === 'Tocopilla' ? 'Tocopilla (ANF)' : `${g} (Chañaral)`;
    html += `<tr><td>${label}</td>`;
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${ym}-${String(d).padStart(2, '0')}`;
      const val = (calMap[g] && calMap[g][iso]) || '';
      const cls = val === 'T' ? 'cal-T' : val === 'B' ? 'cal-B' : 'cal-empty';
      html += `<td class="cal-cell ${cls}" data-cal-g="${g}" data-cal-d="${iso}">${val || '·'}</td>`;
    }
    html += `</tr>`;
  });

  html += `</tbody></table>`;
  document.getElementById('shift-calendar-wrap').innerHTML = html;
}

document.getElementById('cal-month').addEventListener('change', renderShiftCalendar);

document.getElementById('shift-calendar-wrap').addEventListener('click', (e) => {
  const cell = e.target.closest('.cal-cell');
  if (!cell) return;
  const g = cell.dataset.calG;
  const d = cell.dataset.calD;
  const calMap = getCalendarMap();
  calMap[g] = calMap[g] || {};
  const cur = calMap[g][d] || '';
  const next = cur === '' ? 'T' : cur === 'T' ? 'B' : '';
  if (next) calMap[g][d] = next;
  else delete calMap[g][d];
  saveCalendarMap(calMap);
  renderShiftCalendar();
});

document.getElementById('btn-gen-14x7').addEventListener('click', () => {
  const ym = document.getElementById('cal-month').value || todayISO().slice(0, 7);
  const startG1 = prompt('Fecha de inicio de TRABAJO (T) para Grupo 1 (formato AAAA-MM-DD):', `${ym}-01`);
  if (!startG1) return;
  const calMap = getCalendarMap();
  const [year, month] = ym.split('-').map(Number);
  const daysInMonth = new Date(year, month, 0).getDate();

  const offsets = { 'Grupo 1': 0, 'Grupo 2': 7, 'Grupo 3': 14 };
  const [sy, sm, sd] = startG1.split('-').map(Number);
  const baseDate = new Date(sy, sm - 1, sd);

  Object.entries(offsets).forEach(([g, off]) => {
    calMap[g] = calMap[g] || {};
    for (let d = 1; d <= daysInMonth; d++) {
      const cur = new Date(year, month - 1, d);
      const diff = Math.round((cur - baseDate) / (1000 * 60 * 60 * 24)) - off;
      const mod = ((diff % 21) + 21) % 21;
      const iso = `${ym}-${String(d).padStart(2, '0')}`;
      calMap[g][iso] = mod < 14 ? 'T' : 'B';
    }
  });

  saveCalendarMap(calMap);
  renderShiftCalendar();
  showToast('Ciclo 14x7 (T/B) generado para Grupos 1, 2 y 3');
});

function renderOverviewTable() {
  const gf = document.getElementById('overview-group-filter').value;
  const selectedStatuses = getCheckedStatuses('overview-status-menu');
  const tbody = document.querySelector('#overview-table tbody');

  const rows = state.drivers.filter((d) => {
    if (gf !== 'all' && d.group !== gf) return false;
    if (!selectedStatuses.has(d.opStatus || 'working')) return false;
    return true;
  });

  tbody.innerHTML = rows.length ? rows.map((d) => {
    const [opTxt, opCls] = OP_STATUS[d.opStatus] || OP_STATUS.working;
    const [auTxt, auCls] = AUTH_STATUS[d.authStatus] || AUTH_STATUS.pending;
    return `
      <tr>
        <td><strong>${d.group}</strong></td>
        <td>${escapeHtml(d.name)}<br><small style="color:var(--muted)">${escapeHtml(d.rut)}</small></td>
        <td>${escapeHtml(getTruckLabel(d.truckId))}</td>
        <td><span class="badge ${opCls}">${opTxt}</span>${statusRangeText(d) ? `<br><small style="color:var(--muted)">${escapeHtml(statusRangeText(d))}</small>` : ''}</td>
        <td><span class="badge ${auCls}">${auTxt}</span></td>
        <td>${expiryBadge(d.contractEnd, 'Cont: ')} ${expiryBadge(d.licenseExpiry, 'Lic: ')}</td>
      </tr>
    `;
  }).join('') : `<tr><td colspan="6" style="text-align:center;color:var(--muted)">Sin registros</td></tr>`;
}

document.getElementById('overview-group-filter').addEventListener('change', renderOverviewTable);

// Filtros de estados con checkboxes (Todos / Ninguno)
function getCheckedStatuses(menuId) {
  return new Set(
    Array.from(document.querySelectorAll(`#${menuId} input[type="checkbox"]`))
      .filter(cb => cb.checked)
      .map(cb => cb.value)
  );
}

function updateStatusFilterLabel(menuId, toggleId) {
  const boxes = Array.from(document.querySelectorAll(`#${menuId} input[type="checkbox"]`));
  const checked = boxes.filter(cb => cb.checked).length;
  const label = document.getElementById(toggleId);
  if (!checked) label.textContent = 'Estados: Ninguno ▾';
  else if (checked === boxes.length) label.textContent = 'Estados: Todos ▾';
  else label.textContent = `Estados: ${checked}/${boxes.length} ▾`;
}

function closeStatusMenus(exceptMenuId = null) {
  ['overview-status-menu', 'drivers-status-menu'].forEach((id) => {
    if (id !== exceptMenuId) {
      const menu = document.getElementById(id);
      if (menu) menu.style.display = 'none';
    }
  });
}

function setupStatusFilter({ menuId, toggleId, allId, noneId, onChange }) {
  const menu = document.getElementById(menuId);
  const boxes = Array.from(menu.querySelectorAll('input[type="checkbox"]'));

  document.getElementById(toggleId).addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = menu.style.display === 'none';
    closeStatusMenus(willOpen ? menuId : null);
    menu.style.display = willOpen ? 'flex' : 'none';
  });

  document.getElementById(allId).addEventListener('click', () => {
    boxes.forEach(cb => { cb.checked = true; });
    updateStatusFilterLabel(menuId, toggleId);
    onChange();
  });

  document.getElementById(noneId).addEventListener('click', () => {
    boxes.forEach(cb => { cb.checked = false; });
    updateStatusFilterLabel(menuId, toggleId);
    onChange();
  });

  boxes.forEach((cb) => {
    cb.addEventListener('change', () => {
      updateStatusFilterLabel(menuId, toggleId);
      onChange();
    });
  });

  menu.addEventListener('click', (e) => e.stopPropagation());
}

setupStatusFilter({
  menuId: 'overview-status-menu',
  toggleId: 'overview-status-toggle',
  allId: 'overview-status-all',
  noneId: 'overview-status-none',
  onChange: renderOverviewTable
});

setupStatusFilter({
  menuId: 'drivers-status-menu',
  toggleId: 'drivers-status-toggle',
  allId: 'drivers-status-all',
  noneId: 'drivers-status-none',
  onChange: renderDriversList
});

document.addEventListener('click', () => closeStatusMenus());

// ---------- Tab Choferes e Ingresos (PDF) ----------
function renderDriversList() {
  const q = document.getElementById('filter-drv-search').value.trim().toLowerCase();
  const gf = document.getElementById('filter-drv-group').value;
  const af = document.getElementById('filter-drv-auth').value;
  const selectedStatuses = getCheckedStatuses('drivers-status-menu');

  const list = state.drivers.filter((d) => {
    if (gf !== 'all' && d.group !== gf) return false;
    if (af !== 'all' && d.authStatus !== af) return false;
    if (!selectedStatuses.has(d.opStatus || 'working')) return false;
    if (q) {
      const hay = `${d.name} ${d.rut} ${getTruckLabel(d.truckId)}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const container = document.getElementById('drivers-list');
  if (!list.length) {
    container.innerHTML = `<div class="card" style="padding:32px;text-align:center;color:var(--muted)">No hay choferes con este filtro.</div>`;
    return;
  }

  container.innerHTML = list.map((d) => {
    const [opTxt, opCls] = OP_STATUS[d.opStatus] || OP_STATUS.working;
    const [auTxt, auCls] = AUTH_STATUS[d.authStatus] || AUTH_STATUS.pending;
    const pills = Object.entries(DOC_META).map(([k, [, label]]) => {
      const ok = Boolean(d.docs && d.docs[k]);
      return `<span class="doc-pill ${ok ? 'ok' : 'missing'}">${ok ? '✓' : '·'} ${label}</span>`;
    }).join('');

    return `
      <div class="submission-card">
        <div class="sub-main">
          <div class="sub-title-row">
            <strong>${escapeHtml(d.name)}</strong>
            <span class="badge ${auCls}">${auTxt}</span>
            <span class="badge ${opCls}">${opTxt}</span>
          </div>
          <div class="sub-meta">
            <span>🪪 ${escapeHtml(d.rut)}</span>
            <span>👥 ${d.group}</span>
            <span>🚛 ${escapeHtml(getTruckLabel(d.truckId))}</span>
            ${statusRangeText(d) ? `<span>🗓️ ${escapeHtml(statusRangeText(d))}</span>` : ''}
          </div>
          <div class="doc-pills">${pills}</div>
        </div>
        <div class="sub-actions">
          <button class="btn btn-outline btn-sm" data-drv-act="view" data-id="${d.id}">Ver / Editar</button>
          <button class="btn btn-primary btn-sm" data-drv-act="pdf" data-id="${d.id}">Descargar PDF</button>
          <button class="btn btn-success btn-sm" data-drv-act="email" data-id="${d.id}">Correo</button>
        </div>
      </div>
    `;
  }).join('');
}

['filter-drv-search', 'filter-drv-group', 'filter-drv-auth'].forEach((id) => {
  document.getElementById(id).addEventListener('input', renderDriversList);
  document.getElementById(id).addEventListener('change', renderDriversList);
});

document.getElementById('drivers-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-drv-act]');
  if (!btn) return;
  const drv = state.drivers.find(d => d.id === btn.dataset.id);
  if (!drv) return;
  const act = btn.dataset.drvAct;

  if (act === 'pdf') {
    const file = await generateDriverAuthorizationPDF(drv, getTruckLabel(drv.truckId));
    showToast(`PDF descargado: ${file}`);
  } else if (act === 'email') {
    const to = getSettings().authEmail || '';
    const sub = encodeURIComponent(`Autorización Ingreso - ${drv.name} (${drv.rut}) - ${getTruckLabel(drv.truckId)}`);
    const body = encodeURIComponent(
      `Estimado/a,\n\nA continuación le envío la siguiente información para entrar a faena:\n\n` +
      `Conductor: ${drv.name}\n` +
      `RUT: ${drv.rut}\n` +
      `Grupo: ${drv.group}\n` +
      `Camión: ${getTruckLabel(drv.truckId)}\n\n` +
      `Adjunto encontrará el PDF con cédula, licencia, certificado de antecedentes, hoja de vida, currículum y examen psicosensotécnico.\n\n` +
      `Saludos.`
    );
    drv.authStatus = drv.authStatus === 'pending' ? 'sent' : drv.authStatus;
    await dbPut('drivers', drv);
    invalidateCache('drivers');
    await refreshDrivers();
    window.location.href = `mailto:${to}?subject=${sub}&body=${body}`;
    showToast('Abriendo correo. Descarga el PDF y adjúntalo manualmente.');
  } else if (act === 'view') {
    openAdminDriverForm(drv);
  }
});

// Abre la ficha completa del chofer en el modal del admin (mismas opciones que terreno)
function openAdminDriverForm(drv = null) {
  openDriverForm(drv);
  const form = document.getElementById('form-driver');
  document.getElementById('modal-driver-form-title').textContent = drv ? `Editar Chofer — ${drv.name}` : 'Nuevo Chofer';
  document.getElementById('modal-driver-form-body').appendChild(form);
  form.style.display = 'block';

  const delBtn = document.getElementById('btn-admin-delete-driver');
  if (drv) {
    delBtn.style.display = 'inline-flex';
    delBtn.onclick = async () => {
      if (!confirm(`¿Eliminar a ${drv.name}?`)) return;
      await dbDelete('drivers', drv.id);
      closeDriverForm();
      invalidateCache('drivers');
      await refreshDrivers();
      showToast(`Chofer ${drv.name} eliminado`, {
        undo: async () => {
          await dbPut('drivers', drv);
          invalidateCache('drivers');
          await refreshDrivers();
          showToast(`Chofer ${drv.name} restaurado`);
        }
      });
    };
  } else {
    delBtn.style.display = 'none';
    delBtn.onclick = null;
  }

  openModal('modal-driver-form');
}


// ---------- Tab Pasajes Aéreos + Importador Excel ----------
function getFilteredFlights() {
  const gf = document.getElementById('filter-flight-group').value;
  const q = document.getElementById('filter-flight-search').value.trim().toLowerCase();
  const map = Object.fromEntries(state.drivers.map(d => [d.id, d]));

  return state.flights.filter((f) => {
    const drv = map[f.driverId];
    const grp = f.group || (drv ? drv.group : '');
    if (gf !== 'all' && grp !== gf) return false;
    if (q) {
      const hay = `${drv ? drv.name : (f.driverName || '')} ${f.reservationCode} ${f.airline || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderFlightsTable() {
  const map = Object.fromEntries(state.drivers.map(d => [d.id, d]));
  const rows = getFilteredFlights();
  const tbody = document.querySelector('#flights-table tbody');
  tbody.innerHTML = rows.length ? rows.map((f) => {
    const drv = map[f.driverId];
    const grp = f.group || (drv ? drv.group : '—');
    const route = grp === 'Tocopilla' ? 'SCL ↔ ANF' : 'SCL ↔ CPO';
    const name = drv ? drv.name : (f.driverName || 'Chofer');
    return `
      <tr>
        <td><strong>${escapeHtml(grp)}</strong><br><small style="color:var(--muted)">${route}</small></td>
        <td>${escapeHtml(name)}</td>
        <td><span class="badge badge-blue">${escapeHtml(f.reservationCode || '—')}</span>${f.airline ? `<br><small style="color:var(--muted)">✈️ ${escapeHtml(f.airline)}</small>` : ''}</td>
        <td>${formatDateCL(f.outboundDate) || f.outboundDate || '—'} · ${f.outboundTime || ''}</td>
        <td>${formatDateCL(f.returnDate) || f.returnDate || '—'} · ${f.returnTime || ''}</td>
        <td>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn btn-outline btn-sm" data-edit-flight="${f.id}">Editar</button>
            <button class="btn btn-danger-ghost btn-sm" data-del-flight="${f.id}">Eliminar</button>
          </div>
        </td>
      </tr>
    `;
  }).join('') : `<tr><td colspan="6" style="text-align:center;color:var(--muted)">No hay pasajes registrados. Usa "+ Agregar Pasaje" o "Importar Excel (.xlsx)".</td></tr>`;
}

function openFlightModal(flight = null) {
  const form = document.getElementById('form-flight');
  form.reset();
  document.getElementById('flt-id').value = flight ? flight.id : '';

  const driverSel = document.getElementById('flt-driver');
  // Si el chofer del pasaje no está en el listado (p. ej. quedó inactivo), lo agregamos para no perder la asignación.
  if (flight && flight.driverId && !driverSel.querySelector(`option[value="${CSS.escape(flight.driverId)}"]`)) {
    const drv = state.drivers.find(d => d.id === flight.driverId);
    const opt = document.createElement('option');
    opt.value = flight.driverId;
    opt.textContent = drv ? `${drv.name} (${drv.group})` : (flight.driverName || 'Chofer');
    driverSel.appendChild(opt);
  }

  if (flight) {
    if (flight.driverId) driverSel.value = flight.driverId;
    document.getElementById('flt-airline').value = flight.airline || '';
    document.getElementById('flt-code').value = flight.reservationCode || '';
    document.getElementById('flt-out-date').value = flight.outboundDate || '';
    document.getElementById('flt-out-time').value = flight.outboundTime || '';
    document.getElementById('flt-ret-date').value = flight.returnDate || '';
    document.getElementById('flt-ret-time').value = flight.returnTime || '';
    document.getElementById('modal-flight-title').textContent = 'Editar Pasaje Aéreo';
    document.getElementById('btn-save-flight').textContent = 'Guardar Cambios';
  } else {
    document.getElementById('modal-flight-title').textContent = 'Registrar Pasaje Aéreo';
    document.getElementById('btn-save-flight').textContent = 'Guardar Pasaje';
  }

  openModal('modal-flight');
}

document.getElementById('filter-flight-group').addEventListener('change', renderFlightsTable);
document.getElementById('filter-flight-search').addEventListener('input', renderFlightsTable);
document.getElementById('btn-add-flight').addEventListener('click', () => openFlightModal(null));
document.getElementById('btn-export-flights-pdf').addEventListener('click', () => {
  const map = Object.fromEntries(state.drivers.map(d => [d.id, d]));
  generateFlightsPDF(getFilteredFlights(), map, document.getElementById('filter-flight-group').value);
});

// Importador Excel (.xlsx / .xls / .csv) inteligente con previsualización y mapeo
let pendingImportState = null;

document.getElementById('btn-import-excel').addEventListener('click', () => {
  document.getElementById('input-import-excel').click();
});

function normText(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function detectGroupText(text, fallback = 'Grupo 1') {
  const s = normText(text);
  if (!s) return fallback;
  if (s.includes('tocopilla') || s.includes('antofa') || /\banf\b/.test(s)) return 'Tocopilla';
  if (/\bgrupo\s*1\b|\bg\s*1\b|\bturno\s*1\b/.test(s) || /\buno\b/.test(s) || s === '1') return 'Grupo 1';
  if (/\bgrupo\s*2\b|\bg\s*2\b|\bturno\s*2\b/.test(s) || /\bdos\b/.test(s) || s === '2') return 'Grupo 2';
  if (/\bgrupo\s*3\b|\bg\s*3\b|\bturno\s*3\b/.test(s) || /\btres\b/.test(s) || s === '3') return 'Grupo 3';
  if (s.includes('1')) return 'Grupo 1';
  if (s.includes('2')) return 'Grupo 2';
  if (s.includes('3')) return 'Grupo 3';
  return fallback;
}

function expandSheetMerges(sheet, rawRows) {
  const merges = sheet['!merges'] || [];
  for (const m of merges) {
    const val = (rawRows[m.s.r] && rawRows[m.s.r][m.s.c] !== undefined) ? rawRows[m.s.r][m.s.c] : '';
    if (val === '' || val === null || val === undefined) continue;
    for (let r = m.s.r; r <= m.e.r; r++) {
      if (!rawRows[r]) rawRows[r] = [];
      for (let c = m.s.c; c <= m.e.c; c++) {
        if (rawRows[r][c] === '' || rawRows[r][c] === undefined || rawRows[r][c] === null) {
          rawRows[r][c] = val;
        }
      }
    }
  }
  return rawRows;
}

const MONTHS_ES = {
  ene: 1, enero: 1, feb: 2, febrero: 2, mar: 3, marzo: 3, abr: 4, abril: 4,
  may: 5, mayo: 5, jun: 6, junio: 6, jul: 7, julio: 7, ago: 8, agosto: 8,
  sep: 9, sept: 9, septiembre: 9, oct: 10, octubre: 10, nov: 11, noviembre: 11, dic: 12, diciembre: 12
};

function parseExcelDateVal(val) {
  if (val === '' || val === null || val === undefined) return '';
  if (typeof val === 'number' && val > 25000 && val < 80000 && typeof XLSX !== 'undefined' && XLSX.SSF) {
    const d = XLSX.SSF.parse_date_code(val);
    if (d && d.y && d.m && d.d) {
      return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
    }
  }
  if (val instanceof Date && !isNaN(val)) {
    return `${val.getFullYear()}-${String(val.getMonth() + 1).padStart(2, '0')}-${String(val.getDate()).padStart(2, '0')}`;
  }
  const s = String(val).trim();
  if (!s) return '';
  // YYYY-MM-DD
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  // DD/MM/YYYY or DD-MM-YY
  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})/);
  if (m) {
    const yr = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${yr}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  // 15 dic 2026 or 15-dic
  m = normText(s).match(/^(\d{1,2})\s*[-/\sde]+\s*([a-z]+)(?:\s*[-/\sde]+\s*(\d{2,4}))?/);
  if (m && MONTHS_ES[m[2]]) {
    const yr = m[3] ? (m[3].length === 2 ? `20${m[3]}` : m[3]) : String(new Date().getFullYear());
    return `${yr}-${String(MONTHS_ES[m[2]]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  return s;
}

function parseExcelTimeVal(val) {
  if (val === '' || val === null || val === undefined) return '';
  if (typeof val === 'number') {
    const frac = val % 1;
    if (frac > 0 || val === 0) {
      const totalMin = Math.round(frac * 24 * 60);
      const hh = Math.floor(totalMin / 60) % 24;
      const mm = totalMin % 60;
      return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    }
  }
  const s = String(val).trim();
  const m = s.match(/(\d{1,2}):(\d{2})(?:\s*(am|pm))?/i);
  if (!m) return '';
  let hh = parseInt(m[1], 10);
  const mm = m[2];
  if (m[3]) {
    if (m[3].toLowerCase() === 'pm' && hh < 12) hh += 12;
    if (m[3].toLowerCase() === 'am' && hh === 12) hh = 0;
  }
  return `${String(hh).padStart(2, '0')}:${mm}`;
}

function autoDetectColumns(headerRow) {
  const normCells = headerRow.map(normText);
  const findCol = (regex, excludeRegex = null) =>
    normCells.findIndex(c => c && regex.test(c) && (!excludeRegex || !excludeRegex.test(c)));

  const name = findCol(/^(nombre|nombres|pasajero|chofer|conductor|trabajador|colaborador|personal)/) !== -1
    ? findCol(/^(nombre|nombres|pasajero|chofer|conductor|trabajador|colaborador|personal)/)
    : findCol(/nombre|pasajero|chofer|conductor|trabajador/);
  const lastName = findCol(/apellido/);
  const rut = findCol(/\brut\b|\brun\b|cedula|dni/);
  const code = findCol(/reserva|codigo|cod\.?\s*res|pnr|localizador|boleto|ticket/);
  const group = findCol(/grupo|faena|turno|obra/);
  const direction = findCol(/tramo|trayecto|sentido|tipo|direccion|ruta/);
  const outDate = findCol(/fecha.*ida|fecha.*sal|fecha.*sub|\bida\b|salida|subida/) !== -1
    ? findCol(/fecha.*ida|fecha.*sal|fecha.*sub|\bida\b|salida|subida/)
    : findCol(/^fecha$/);
  const outTime = findCol(/hora.*ida|hora.*sal|hora.*sub/) !== -1
    ? findCol(/hora.*ida|hora.*sal|hora.*sub/)
    : findCol(/^hora$|horario/, /regreso|vuelta|retorno|bajada/);
  const retDate = findCol(/regreso|vuelta|retorno|bajada/);
  const retTime = findCol(/hora.*reg|hora.*vue|hora.*ret|hora.*baj/);

  return { name, lastName, rut, code, group, direction, outDate, outTime, retDate, retTime };
}

function findHeaderRowIndex(rows) {
  let bestIdx = -1;
  let bestScore = 0;
  const limit = Math.min(rows.length, 30);
  for (let i = 0; i < limit; i++) {
    const joined = rows[i].map(normText).join(' ');
    if (!joined.trim()) continue;
    let score = 0;
    if (/nombre|pasajero|chofer|conductor|trabajador/.test(joined)) score += 3;
    if (/reserva|codigo|pnr|localizador|boleto/.test(joined)) score += 2;
    if (/\brut\b|\brun\b/.test(joined)) score += 2;
    if (/fecha|ida|regreso|vuelta|salida|retorno|subida|bajada/.test(joined)) score += 2;
    if (/hora|tramo|ruta|grupo/.test(joined)) score += 1;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestScore >= 2 ? bestIdx : -1;
}

function extractFlightsFromSheet(sheetCfg) {
  const { rows, headerIdx, defaultGroup, map } = sheetCfg;
  const startRow = headerIdx >= 0 ? headerIdx + 1 : 0;
  let activeGroup = defaultGroup;
  const rawItems = [];

  for (let r = startRow; r < rows.length; r++) {
    const row = rows[r];
    if (!row || !row.length) continue;
    const nonEmpty = row.map(c => String(c ?? '').trim()).filter(Boolean);
    if (nonEmpty.length === 0) continue;

    // Detectar fila separadora de sección (ej: "GRUPO 2", "TOCOPILLA")
    if (nonEmpty.length <= 2) {
      const maybeGrp = normText(nonEmpty[0]);
      if (/^(grupo\s*[123]|tocopilla|antofagasta|chanaral)/.test(maybeGrp)) {
        activeGroup = detectGroupText(nonEmpty[0], activeGroup);
        continue;
      }
    }

    const getCell = (idx) => (idx >= 0 && idx < row.length) ? row[idx] : '';
    let nameVal = String(getCell(map.name) ?? '').trim();
    const lastVal = String(getCell(map.lastName) ?? '').trim();
    if (lastVal && nameVal && !nameVal.toLowerCase().includes(lastVal.toLowerCase())) {
      nameVal = `${nameVal} ${lastVal}`.trim();
    }
    if (!nameVal && map.name < 0) nameVal = nonEmpty[0] || '';

    const nName = normText(nameVal);
    if (!nameVal || /^(nombre|pasajero|chofer|conductor|total|subtotal|grupo|fecha)/.test(nName)) continue;
    if (/^\d+$/.test(nameVal) && nameVal.length < 5) continue;

    const rutVal = map.rut >= 0 ? String(getCell(map.rut) ?? '').trim() : '';
    const codeVal = map.code >= 0 ? String(getCell(map.code) ?? '').trim().toUpperCase() : '';
    const grpVal = map.group >= 0 ? detectGroupText(String(getCell(map.group) ?? ''), activeGroup) : activeGroup;
    const dirVal = map.direction >= 0 ? normText(String(getCell(map.direction) ?? '')) : '';

    let outDate = parseExcelDateVal(getCell(map.outDate));
    let outTime = parseExcelTimeVal(getCell(map.outTime));
    let retDate = parseExcelDateVal(getCell(map.retDate));
    let retTime = parseExcelTimeVal(getCell(map.retTime));

    // Si la hoja tiene una fila por tramo (Ida/Subida vs Regreso/Vuelta/Bajada) sin columna retDate
    const isReturnLeg = map.retDate < 0 && /(regreso|vuelta|retorno|bajada|cpo\s*[-–>]\s*scl|anf\s*[-–>]\s*scl)/.test(dirVal);
    if (isReturnLeg) {
      retDate = outDate;
      retTime = outTime;
      outDate = '';
      outTime = '';
    }

    if (!codeVal && !outDate && !retDate) continue;

    rawItems.push({
      group: grpVal,
      driverName: nameVal,
      rut: rutVal ? formatRut(rutVal) : '',
      reservationCode: codeVal,
      outboundDate: outDate,
      outboundTime: outTime,
      returnDate: retDate,
      returnTime: retTime
    });
  }

  // Emparejar filas separadas de Ida y Regreso del mismo chofer/reserva
  const merged = [];
  for (const item of rawItems) {
    const keyName = normText(item.driverName);
    const existing = merged.find(m =>
      normText(m.driverName) === keyName &&
      (!item.reservationCode || !m.reservationCode || m.reservationCode === item.reservationCode) &&
      ((!m.returnDate && item.returnDate && !item.outboundDate) || (!m.outboundDate && item.outboundDate && !item.returnDate))
    );
    if (existing) {
      if (!existing.outboundDate && item.outboundDate) {
        existing.outboundDate = item.outboundDate;
        existing.outboundTime = existing.outboundTime || item.outboundTime;
      }
      if (!existing.returnDate && item.returnDate) {
        existing.returnDate = item.returnDate;
        existing.returnTime = existing.returnTime || item.returnTime;
      }
      if (!existing.reservationCode && item.reservationCode) existing.reservationCode = item.reservationCode;
      if (!existing.rut && item.rut) existing.rut = item.rut;
    } else {
      merged.push(item);
    }
  }
  return merged;
}

function renderImportModal() {
  if (!pendingImportState) return;
  const body = document.getElementById('imp-modal-body');
  let totalFlights = 0;

  const sheetsHtml = pendingImportState.sheets.map((s, sIdx) => {
    const flights = s.enabled ? extractFlightsFromSheet(s) : [];
    totalFlights += flights.length;
    const headers = s.headerIdx >= 0 ? s.rows[s.headerIdx] : (s.rows[0] || []);
    const colOpts = (selectedIdx) => {
      let opts = `<option value="-1" ${selectedIdx < 0 ? 'selected' : ''}>(No usar)</option>`;
      headers.forEach((h, i) => {
        const lbl = String(h || '').trim() || `Columna ${i + 1}`;
        opts += `<option value="${i}" ${selectedIdx === i ? 'selected' : ''}>${escapeHtml(lbl.slice(0, 28))}</option>`;
      });
      return opts;
    };

    const previewRows = flights.slice(0, 6).map(f => `
      <tr>
        <td><strong>${escapeHtml(f.group)}</strong></td>
        <td>${escapeHtml(f.driverName)}${f.rut ? `<br><small style="color:var(--muted)">${escapeHtml(f.rut)}</small>` : ''}</td>
        <td><span class="badge badge-blue">${escapeHtml(f.reservationCode || '—')}</span></td>
        <td>${formatDateCL(f.outboundDate) || f.outboundDate || '—'} ${f.outboundTime}</td>
        <td>${formatDateCL(f.returnDate) || f.returnDate || '—'} ${f.returnTime}</td>
      </tr>
    `).join('');

    return `
      <div class="imp-sheet-card" data-sheet-idx="${sIdx}">
        <div class="imp-sheet-head">
          <label class="imp-sheet-title">
            <input type="checkbox" class="imp-sheet-toggle" data-sidx="${sIdx}" ${s.enabled ? 'checked' : ''} />
            <span>Hoja: ${escapeHtml(s.sheetName)}</span>
            <span class="badge ${flights.length ? 'badge-green' : 'badge-slate'}">${flights.length} pasajes</span>
          </label>
          <div style="display:flex;align-items:center;gap:8px;">
            <small style="color:var(--muted)">Grupo por defecto:</small>
            <select class="imp-sheet-group" data-sidx="${sIdx}" style="width:auto;padding:4px 8px;font-size:12.5px;">
              ${ALL_GROUPS.map(g => `<option value="${g}" ${s.defaultGroup === g ? 'selected' : ''}>${g}</option>`).join('')}
            </select>
          </div>
        </div>
        ${s.enabled ? `
          <div class="imp-map-grid">
            <div class="field"><label>Chofer / Nombre</label><select class="imp-col-map" data-sidx="${sIdx}" data-key="name">${colOpts(s.map.name)}</select></div>
            <div class="field"><label>RUT (opcional)</label><select class="imp-col-map" data-sidx="${sIdx}" data-key="rut">${colOpts(s.map.rut)}</select></div>
            <div class="field"><label>N° Reserva</label><select class="imp-col-map" data-sidx="${sIdx}" data-key="code">${colOpts(s.map.code)}</select></div>
            <div class="field"><label>Fecha Ida</label><select class="imp-col-map" data-sidx="${sIdx}" data-key="outDate">${colOpts(s.map.outDate)}</select></div>
            <div class="field"><label>Hora Ida</label><select class="imp-col-map" data-sidx="${sIdx}" data-key="outTime">${colOpts(s.map.outTime)}</select></div>
            <div class="field"><label>Fecha Regreso</label><select class="imp-col-map" data-sidx="${sIdx}" data-key="retDate">${colOpts(s.map.retDate)}</select></div>
            <div class="field"><label>Hora Regreso</label><select class="imp-col-map" data-sidx="${sIdx}" data-key="retTime">${colOpts(s.map.retTime)}</select></div>
            <div class="field"><label>Grupo / Tramo</label><select class="imp-col-map" data-sidx="${sIdx}" data-key="group">${colOpts(s.map.group)}</select></div>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Grupo</th><th>Chofer</th><th>Reserva</th><th>Ida</th><th>Regreso</th></tr></thead>
              <tbody>${previewRows || '<tr><td colspan="5" style="text-align:center;color:var(--muted)">No se detectaron filas válidas. Ajusta el mapeo arriba.</td></tr>'}</tbody>
            </table>
            ${flights.length > 6 ? `<small style="color:var(--muted);display:block;margin-top:4px;">...y ${flights.length - 6} pasajes más en esta hoja.</small>` : ''}
          </div>
        ` : ''}
      </div>
    `;
  }).join('');

  body.innerHTML = `
    <div class="imp-summary">
      <span>Se detectaron <strong>${totalFlights}</strong> pasajes en <strong>${pendingImportState.sheets.length}</strong> hoja(s). Revisa si las columnas coinciden:</span>
      <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
        <input type="checkbox" id="imp-skip-dupes" ${pendingImportState.skipDupes ? 'checked' : ''} />
        <span>Evitar duplicados existentes</span>
      </label>
    </div>
    ${sheetsHtml}
  `;

  document.getElementById('btn-confirm-import-excel').textContent = `Confirmar e Importar (${totalFlights})`;
  document.getElementById('btn-confirm-import-excel').disabled = totalFlights === 0;
}

document.getElementById('imp-modal-body').addEventListener('change', (e) => {
  if (!pendingImportState) return;
  if (e.target.id === 'imp-skip-dupes') {
    pendingImportState.skipDupes = e.target.checked;
    return;
  }
  const sIdx = Number(e.target.dataset.sidx);
  const sheet = pendingImportState.sheets[sIdx];
  if (!sheet) return;
  if (e.target.classList.contains('imp-sheet-toggle')) {
    sheet.enabled = e.target.checked;
  } else if (e.target.classList.contains('imp-sheet-group')) {
    sheet.defaultGroup = e.target.value;
  } else if (e.target.classList.contains('imp-col-map')) {
    sheet.map[e.target.dataset.key] = Number(e.target.value);
  }
  renderImportModal();
});

document.getElementById('btn-confirm-import-excel').addEventListener('click', async () => {
  if (!pendingImportState) return;
  await loadFlightsIfNeeded();
  let importedCount = 0;
  let skippedCount = 0;

  for (const s of pendingImportState.sheets) {
    if (!s.enabled) continue;
    const items = extractFlightsFromSheet(s);
    for (const item of items) {
      let drv = state.drivers.find(d =>
        (item.rut && cleanRut(d.rut) === cleanRut(item.rut)) ||
        normText(d.name) === normText(item.driverName)
      );

      if (!drv) {
        drv = {
          id: crypto.randomUUID ? crypto.randomUUID() : `drv-${Date.now()}-${Math.random()}`,
          createdAt: Date.now(),
          name: item.driverName,
          rut: item.rut || 'Por completar',
          group: item.group,
          faena: item.group === 'Tocopilla' ? 'Tocopilla' : 'Chañaral',
          docs: {},
          authStatus: 'authorized',
          opStatus: 'working'
        };
        await dbPut('drivers', drv);
        state.drivers.push(drv);
      }

      if (pendingImportState.skipDupes) {
        const exists = state.flights.some(f =>
          (f.driverId === drv.id || normText(f.driverName) === normText(item.driverName)) &&
          (f.reservationCode || '') === item.reservationCode &&
          (f.outboundDate || '') === item.outboundDate &&
          (f.returnDate || '') === item.returnDate
        );
        if (exists) {
          skippedCount++;
          continue;
        }
      }

      await dbPut('flights', {
        id: crypto.randomUUID ? crypto.randomUUID() : `flt-${Date.now()}-${Math.random()}`,
        driverId: drv.id,
        driverName: item.driverName,
        group: item.group,
        reservationCode: item.reservationCode,
        outboundDate: item.outboundDate,
        outboundTime: item.outboundTime,
        returnDate: item.returnDate,
        returnTime: item.returnTime
      });
      importedCount++;
    }
  }

  closeModal('modal-import-excel');
  pendingImportState = null;
  invalidateCache('flights');
  await refreshData(true); // fuerza recarga completa tras importación masiva
  showToast(skippedCount
    ? `Importados ${importedCount} pasajes (${skippedCount} duplicados omitidos)`
    : `Importados ${importedCount} pasajes desde Excel`);
});

document.getElementById('input-import-excel').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file || typeof XLSX === 'undefined') return;
  try {
    const data = await file.arrayBuffer();
    const wb = XLSX.read(data, { type: 'array', cellDates: false });
    const sheets = [];

    for (const sheetName of wb.SheetNames) {
      const sheet = wb.Sheets[sheetName];
      const rawRows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' });
      const rows = expandSheetMerges(sheet, rawRows);
      if (!rows.some(r => r.some(c => String(c ?? '').trim() !== ''))) continue;

      const headerIdx = findHeaderRowIndex(rows);
      const map = headerIdx >= 0
        ? autoDetectColumns(rows[headerIdx])
        : { name: 0, lastName: -1, rut: -1, code: 1, group: -1, direction: -1, outDate: 2, outTime: -1, retDate: 3, retTime: -1 };

      sheets.push({
        sheetName,
        rows,
        headerIdx,
        defaultGroup: detectGroupText(sheetName, 'Grupo 1'),
        map,
        enabled: true
      });
    }

    e.target.value = '';
    if (!sheets.length) {
      showToast('El archivo Excel está vacío');
      return;
    }

    pendingImportState = { fileName: file.name, sheets, skipDupes: true };
    document.getElementById('imp-file-subtitle').textContent = file.name;
    renderImportModal();
    openModal('modal-import-excel');
  } catch (err) {
    console.error(err);
    showToast('No se pudo leer el archivo Excel');
  }
});

document.getElementById('form-flight').addEventListener('submit', async (e) => {
  e.preventDefault();
  await loadFlightsIfNeeded();
  const drvId = document.getElementById('flt-driver').value;
  const drv = state.drivers.find(d => d.id === drvId);
  const existingId = document.getElementById('flt-id').value;
  const existing = existingId ? state.flights.find(f => f.id === existingId) : null;
  const savedFlight = {
    ...(existing || {}),
    id: existingId || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())),
    driverId: drvId,
    driverName: drv ? drv.name : '',
    group: drv ? drv.group : 'Grupo 1',
    airline: document.getElementById('flt-airline').value,
    reservationCode: document.getElementById('flt-code').value.trim().toUpperCase(),
    outboundDate: document.getElementById('flt-out-date').value,
    outboundTime: document.getElementById('flt-out-time').value,
    returnDate: document.getElementById('flt-ret-date').value,
    returnTime: document.getElementById('flt-ret-time').value
  };
  await dbPut('flights', savedFlight);
  e.target.reset();
  document.getElementById('flt-id').value = '';
  closeModal('modal-flight');
  invalidateCache('flights');
  await loadFlightsIfNeeded(true);
  showToast(existing ? 'Pasaje actualizado' : 'Pasaje guardado', {
    undo: async () => {
      if (existing) await dbPut('flights', existing);
      else await dbDelete('flights', savedFlight.id);
      invalidateCache('flights');
      await loadFlightsIfNeeded(true);
      showToast(existing ? 'Cambios del pasaje revertidos' : 'Pasaje deshecho');
    }
  });
});

document.querySelector('#flights-table tbody').addEventListener('click', async (e) => {
  const editBtn = e.target.closest('[data-edit-flight]');
  if (editBtn) {
    const flight = state.flights.find(f => f.id === editBtn.dataset.editFlight);
    if (flight) openFlightModal(flight);
    return;
  }
  const btn = e.target.closest('[data-del-flight]');
  if (!btn) return;
  const flight = state.flights.find(f => f.id === btn.dataset.delFlight);
  if (!flight) return;
  if (!confirm(`¿Eliminar el pasaje ${flight.reservationCode || ''} de ${flight.driverName || 'este chofer'}?`)) return;
  await dbDelete('flights', flight.id);
  invalidateCache('flights');
  await loadFlightsIfNeeded(true);
  showToast(`Pasaje ${flight.reservationCode || ''} eliminado`.replace(/\s+/g, ' ').trim(), {
    undo: async () => {
      await dbPut('flights', flight);
      invalidateCache('flights');
      await loadFlightsIfNeeded(true);
      showToast('Pasaje restaurado');
    }
  });
});

// ---------- Tab Camiones (Operatividad y Mantenciones) ----------
function truckCardHtml(t) {
  const lastM = t.maintenances && t.maintenances[0];
  const nextDate = lastM ? addMonthsISO(lastM.date, 2) : '';
  return `
    <div class="truck-card">
      <div class="truck-head">
        <div>
          <div class="truck-code">${escapeHtml(t.code)}</div>
          <div class="truck-plate">${escapeHtml(t.plate)} · ${escapeHtml(t.type || 'Camión')}</div>
        </div>
        <button class="btn btn-outline btn-sm" data-trk-edit="${t.id}">Editar</button>
      </div>
      <div class="op-grid">
        <div class="op-item"><span>SOAP</span>${expiryBadge(t.soapExpiry)}</div>
        <div class="op-item"><span>Perm. Circ.</span>${expiryBadge(t.permitExpiry)}</div>
        <div class="op-item"><span>Rev. Técnica</span>${expiryBadge(t.rtExpiry)}</div>
      </div>
      <div class="maint-box">
        <div><strong>Última mantención:</strong> ${lastM ? `${formatDateCL(lastM.date)} — ${escapeHtml(lastM.description)}` : 'Sin registros'}</div>
        <div style="margin-top:6px;"><strong>Próxima (+2 meses):</strong> ${nextDate ? expiryBadge(nextDate) : '—'}</div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-danger-ghost btn-sm" data-trk-del="${t.id}">Eliminar</button>
        <button class="btn btn-primary btn-sm" data-trk-maint="${t.id}">🔧 Ver / Agregar Mantención</button>
      </div>
    </div>
  `;
}

function renderTrucksInto(gridId, query) {
  const grid = document.getElementById(gridId);
  if (!grid) return;
  const q = (query || '').trim().toLowerCase();
  const list = state.trucks.filter(t => !q || `${t.code} ${t.plate}`.toLowerCase().includes(q));
  if (!list.length) {
    grid.innerHTML = `<div class="card" style="padding:32px;text-align:center;color:var(--muted)">No hay camiones registrados.</div>`;
    return;
  }
  grid.innerHTML = list.map(truckCardHtml).join('');
}

function renderTrucksGrid() {
  renderTrucksInto('trucks-list', document.getElementById('filter-truck-search').value);
}

function renderFieldTrucks() {
  const search = document.getElementById('field-truck-search');
  if (!search) return;
  renderTrucksInto('field-trucks-list', search.value);
}

document.getElementById('filter-truck-search').addEventListener('input', renderTrucksGrid);
document.getElementById('field-truck-search').addEventListener('input', renderFieldTrucks);
document.getElementById('btn-export-trucks-pdf').addEventListener('click', () => generateTrucksPDF(state.trucks));
document.getElementById('btn-add-truck').addEventListener('click', () => {
  document.getElementById('form-truck').reset();
  document.getElementById('trk-id').value = '';
  openModal('modal-truck');
});
document.getElementById('btn-field-add-truck').addEventListener('click', () => {
  document.getElementById('form-truck').reset();
  document.getElementById('trk-id').value = '';
  openModal('modal-truck');
});

document.getElementById('form-truck').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('trk-id').value || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()));
  const existing = state.trucks.find(t => t.id === id);
  const previous = existing ? JSON.parse(JSON.stringify(existing)) : null;
  const trk = {
    id,
    code: document.getElementById('trk-code').value.trim().toUpperCase(),
    plate: document.getElementById('trk-plate').value.trim().toUpperCase(),
    type: document.getElementById('trk-type').value.trim(),
    soapExpiry: document.getElementById('trk-soap').value,
    permitExpiry: document.getElementById('trk-permit').value,
    rtExpiry: document.getElementById('trk-rt').value,
    maintenances: existing ? existing.maintenances : []
  };

  // Reflejar de inmediato en pantalla, sin esperar la nube
  const applyTruck = (truck) => {
    const idx = state.trucks.findIndex(t => t.id === truck.id);
    if (idx >= 0) state.trucks[idx] = truck;
    else state.trucks.push(truck);
    state.trucks.sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')));
    renderTrucksGrid();
    renderFieldTrucks();
    populateSelectors();
  };
  applyTruck(trk);
  closeModal('modal-truck');

  try {
    await dbPut('trucks', trk);
  } catch (err) {
    console.error(err);
    state.trucks = state.trucks.filter(t => t.id !== trk.id);
    if (previous) state.trucks.push(previous);
    state.trucks.sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')));
    renderTrucksGrid();
    renderFieldTrucks();
    populateSelectors();
    showToast('No se pudo guardar el camión. Revisa la conexión.');
    return;
  }

  showToast(`Camión ${trk.code} guardado`, {
    undo: async () => {
      if (previous) await dbPut('trucks', previous);
      else await dbDelete('trucks', trk.id);
      invalidateCache('trucks');
      await refreshTrucks();
      showToast(previous ? 'Cambios del camión revertidos' : 'Alta de camión deshecha');
    }
  });
  invalidateCache('trucks');
  await refreshTrucks();
});

async function deleteTruck(t) {
  if (!confirm(`¿Eliminar el camión ${t.code} (${t.plate})?`)) return;
  const snapshot = JSON.parse(JSON.stringify(t));
  state.trucks = state.trucks.filter(x => x.id !== snapshot.id);
  renderTrucksGrid();
  renderFieldTrucks();
  populateSelectors();
  try {
    await dbDelete('trucks', snapshot.id);
  } catch (err) {
    console.error(err);
    state.trucks.push(snapshot);
    state.trucks.sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')));
    renderTrucksGrid();
    renderFieldTrucks();
    populateSelectors();
    showToast('No se pudo eliminar el camión. Revisa la conexión.');
    return;
  }
  showToast(`Camión ${snapshot.code} eliminado`, {
    undo: async () => {
      await dbPut('trucks', snapshot);
      invalidateCache('trucks');
      await refreshTrucks();
      showToast(`Camión ${snapshot.code} restaurado`);
    }
  });
  invalidateCache('trucks');
  await refreshTrucks();
}

function handleTruckGridClick(e) {
  const delBtn = e.target.closest('[data-trk-del]');
  const editBtn = e.target.closest('[data-trk-edit]');
  const maintBtn = e.target.closest('[data-trk-maint]');
  if (delBtn) {
    const t = state.trucks.find(x => x.id === delBtn.dataset.trkDel);
    if (t) deleteTruck(t);
  } else if (editBtn) {
    const t = state.trucks.find(x => x.id === editBtn.dataset.trkEdit);
    if (!t) return;
    document.getElementById('trk-id').value = t.id;
    document.getElementById('trk-code').value = t.code;
    document.getElementById('trk-plate').value = t.plate;
    document.getElementById('trk-type').value = t.type || '';
    document.getElementById('trk-soap').value = t.soapExpiry || '';
    document.getElementById('trk-permit').value = t.permitExpiry || '';
    document.getElementById('trk-rt').value = t.rtExpiry || '';
    openModal('modal-truck');
  } else if (maintBtn) {
    const t = state.trucks.find(x => x.id === maintBtn.dataset.trkMaint);
    if (t) openMaintModal(t);
  }
}

document.getElementById('trucks-list').addEventListener('click', handleTruckGridClick);
document.getElementById('field-trucks-list').addEventListener('click', handleTruckGridClick);

function openMaintModal(truck) {
  document.getElementById('modal-maint-title').textContent = `Mantenciones — ${truck.code} (${truck.plate})`;
  const listHtml = (truck.maintenances || []).length
    ? truck.maintenances.map(m => `
        <div class="maint-box">
          <strong>${formatDateCL(m.date)}</strong> (${escapeHtml(m.by || 'Encargado')}) — Próx: ${formatDateCL(addMonthsISO(m.date, 2))}
          <div>${escapeHtml(m.description)}</div>
        </div>
      `).join('')
    : '<p style="color:var(--muted)">Sin mantenciones registradas.</p>';

  document.getElementById('modal-maint-body').innerHTML = `
    <form id="form-modal-maint" class="form-section">
      <h4>Agregar Nueva Mantención</h4>
      <div class="grid-2">
        <div class="field"><label>Fecha *</label><input type="date" id="mm-date" value="${todayISO()}" required /></div>
        <div class="field"><label>Registrado por</label><input type="text" id="mm-by" placeholder="Ej: Hermano" /></div>
      </div>
      <div class="field" style="margin-top:10px;">
        <label>Detalle del trabajo *</label>
        <input type="text" id="mm-desc" placeholder="Ej: Cambio de aceite y filtros" required />
      </div>
      <div class="modal-footer"><button type="submit" class="btn btn-primary btn-sm">Guardar Mantención</button></div>
    </form>
    <h4>Historial</h4>
    ${listHtml}
  `;

  document.getElementById('form-modal-maint').addEventListener('submit', async (e) => {
    e.preventDefault();
    truck.maintenances = truck.maintenances || [];
    truck.maintenances.unshift({
      date: document.getElementById('mm-date').value,
      description: document.getElementById('mm-desc').value.trim(),
      by: document.getElementById('mm-by').value.trim() || 'Admin'
    });
    truck.maintenances.sort((a, b) => b.date.localeCompare(a.date));
    await dbPut('trucks', truck);
    invalidateCache('trucks');
    await refreshTrucks();
    openMaintModal(truck);
    showToast('Mantención agregada');
  });

  openModal('modal-maint');
}

// ---------- Modales y Configuración ----------
function openModal(id) { document.getElementById(id).style.display = 'grid'; }
function closeModal(id) { document.getElementById(id).style.display = 'none'; }

document.querySelectorAll('[data-close-modal]').forEach((b) => {
  b.addEventListener('click', () => closeModal(b.dataset.closeModal));
});
document.querySelectorAll('.modal-backdrop').forEach((bg) => {
  bg.addEventListener('click', () => { bg.closest('.modal').style.display = 'none'; });
});

function renderUserRolesList() {
  const s = getSettings();
  const roles = s.userRoles || {};
  const container = document.getElementById('user-roles-list');
  if (!container) return;
  container.innerHTML = Object.entries(roles).map(([email, data]) => `
    <div class="user-role-row" data-email="${email}">
      <span class="user-role-email">${email}</span>
      <span class="user-role-badge badge-${data.role === 'admin' ? 'blue' : 'green'}">${data.role === 'admin' ? 'Admin' : 'Encargado'}</span>
      <span class="user-role-group">${data.group || '-'}</span>
      <span class="user-role-faena">${data.faena || '-'}</span>
      <button type="button" class="btn btn-ghost btn-sm btn-del-user" data-email="${email}">Eliminar</button>
    </div>
  `).join('') || '<p style="color:var(--muted);padding:10px;">No hay usuarios configurados. Los permisos reales se definen en Firebase Console → Custom Claims.</p>';

  container.querySelectorAll('.btn-del-user').forEach(btn => {
    btn.addEventListener('click', () => {
      const email = btn.dataset.email;
      delete roles[email];
      saveSettings({ ...s, userRoles: roles });
      renderUserRolesList();
    });
  });
}

document.getElementById('btn-open-settings').addEventListener('click', () => {
  const s = getSettings();
  document.getElementById('cfg-pin-field').value = s.pinField;
  document.getElementById('cfg-pin-admin').value = s.pinAdmin;
  document.getElementById('cfg-auth-email').value = s.authEmail || '';
  document.getElementById('cfg-g1-shift').value = s.groupShifts['Grupo 1'];
  document.getElementById('cfg-g2-shift').value = s.groupShifts['Grupo 2'];
  document.getElementById('cfg-g3-shift').value = s.groupShifts['Grupo 3'];
  document.getElementById('cfg-toc-shift').value = s.groupShifts['Tocopilla'];
  document.getElementById('cfg-firebase').value = s.firebaseConfig || '';
  renderUserRolesList();
  openModal('modal-settings');
});

document.getElementById('btn-add-user').addEventListener('click', () => {
  const email = document.getElementById('new-user-email').value.trim().toLowerCase();
  const role = document.getElementById('new-user-role').value;
  const group = document.getElementById('new-user-group').value;
  const faena = document.getElementById('new-user-faena').value.trim();
  if (!email) return showToast('Ingresa un correo');
  if (role === 'field' && !group && !faena) return showToast('Encargados requieren grupo o faena');

  const s = getSettings();
  s.userRoles = s.userRoles || {};
  s.userRoles[email] = { role, group: group || null, faena: faena || null };
  saveSettings(s);
  renderUserRolesList();
  document.getElementById('new-user-email').value = '';
  document.getElementById('new-user-faena').value = '';
  showToast(`Usuario ${email} agregado (configura Custom Claims en Firebase Console)`);
});

document.getElementById('form-settings').addEventListener('submit', async (e) => {
  e.preventDefault();
  firestoreDb = null;
  authInstance = null; // reiniciar auth si cambia config
  saveSettings({
    pinField: document.getElementById('cfg-pin-field').value.trim() || '1234',
    pinAdmin: document.getElementById('cfg-pin-admin').value.trim() || '9999',
    authEmail: document.getElementById('cfg-auth-email').value.trim(),
    firebaseConfig: document.getElementById('cfg-firebase').value.trim(),
    groupShifts: {
      'Grupo 1': document.getElementById('cfg-g1-shift').value,
      'Grupo 2': document.getElementById('cfg-g2-shift').value,
      'Grupo 3': document.getElementById('cfg-g3-shift').value,
      'Tocopilla': document.getElementById('cfg-toc-shift').value
    }
    // userRoles se maneja por separado con btn-add-user
  });
  clearAllCache(); // cambia la conexión a Firebase → recarga todo
  await refreshData(true);
  closeModal('modal-settings');
  showToast(getCloudDb() ? 'Conectado a la nube (Firebase)' : 'Configuración guardada');
});

// ---------- Datos de Prueba ----------
document.getElementById('btn-seed-demo').addEventListener('click', async () => {
  const t1 = {
    id: 'trk-110', code: 'CM-110', plate: 'LXHD-27', type: 'Camión Tolva',
    soapExpiry: '2027-03-31', permitExpiry: '2027-03-31', rtExpiry: '2026-12-28',
    maintenances: [{ date: '2026-10-15', description: 'Cambio aceite, filtros y frenos', by: 'Hermano' }]
  };
  const t2 = {
    id: 'trk-112', code: 'CM-112', plate: 'PRKJ-88', type: 'Camión Tolva',
    soapExpiry: '2027-03-31', permitExpiry: '2027-03-31', rtExpiry: '2027-04-15',
    maintenances: [{ date: '2026-11-20', description: 'Mantención preventiva 2 meses', by: 'Taller Norte' }]
  };
  await Promise.all([dbPut('trucks', t1), dbPut('trucks', t2)]);

  const d1 = {
    id: 'drv-1', createdAt: Date.now(), name: 'Carlos Muñoz Soto', rut: '15.234.567-8',
    phone: '+56 9 8765 4321', group: 'Grupo 1', truckId: 'trk-110', faena: 'Chañaral',
    licenseExpiry: '2027-06-15', contractStart: '2026-12-01', contractEnd: '2027-01-05',
    psychoExpiry: '2027-08-01', docs: {}, authStatus: 'authorized', opStatus: 'working'
  };
  const d2 = {
    id: 'drv-2', createdAt: Date.now() - 1000, name: 'Luis Paredes Vega', rut: '16.890.123-4',
    phone: '+56 9 7654 3210', group: 'Tocopilla', truckId: 'trk-112', faena: 'Tocopilla',
    licenseExpiry: '2027-09-10', contractStart: '2026-12-10', contractEnd: '2027-04-10',
    psychoExpiry: '2027-09-10', docs: {}, authStatus: 'pending', opStatus: 'off'
  };
  await Promise.all([dbPut('drivers', d1), dbPut('drivers', d2)]);

  await dbPut('flights', {
    id: 'flt-1', driverId: 'drv-1', driverName: 'Carlos Muñoz Soto', group: 'Grupo 1',
    reservationCode: 'LA8492', outboundDate: '2026-12-15', outboundTime: '07:30',
    returnDate: '2026-12-29', returnTime: '19:45'
  });

  clearAllCache();
  await refreshData(true);
  showToast('Datos de prueba cargados');
});