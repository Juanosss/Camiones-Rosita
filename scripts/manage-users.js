/**
 * Gestión de usuarios y custom claims para Camiones Rosita
 * SOLO se ejecuta en backend (tu máquina, CI, Cloud Functions)
 * NUNCA en el navegador.
 *
 * Uso:
 *   node scripts/manage-users.js list
 *   node scripts/manage-users.js add admin@camionesrosita.cl --admin
 *   node scripts/manage-users.js add encargado1@camionesrosita.cl --group="Grupo 1" --faena="Chañaral"
 *   node scripts/manage-users.js remove admin@camionesrosita.cl
 *   node scripts/manage-users.js claims admin@camionesrosita.cl
 */
import 'dotenv/config';
import admin from 'firebase-admin';

// ===== CONFIG =====
const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'camiones-rosita';
const CLIENT_EMAIL = process.env.FIREBASE_ADMIN_CLIENT_EMAIL;
const PRIVATE_KEY = process.env.FIREBASE_ADMIN_PRIVATE_KEY?.replace(/\\n/g, '\n');

let auth, db;

function initFirebase() {
  if (auth) return; // ya inicializado
  if (!CLIENT_EMAIL || !PRIVATE_KEY) {
    console.error('❌ Falta FIREBASE_ADMIN_CLIENT_EMAIL o FIREBASE_ADMIN_PRIVATE_KEY en .env.local');
    console.log('Copia .env.example a .env.local y rellena los valores.');
    process.exit(1);
  }
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: PROJECT_ID,
      clientEmail: CLIENT_EMAIL,
      privateKey: PRIVATE_KEY
    })
  });
  auth = admin.auth();
  db = admin.firestore();
}

// ===== HELPERS =====
async function getUserByEmail(email) {
  try {
    return await auth.getUserByEmail(email);
  } catch (e) {
    if (e.code === 'auth/user-not-found') return null;
    throw e;
  }
}

function printClaims(claims) {
  if (!claims || Object.keys(claims).length === 0) {
    console.log('  (sin custom claims)');
    return;
  }
  Object.entries(claims).forEach(([k, v]) => {
    console.log(`  ${k}: ${JSON.stringify(v)}`);
  });
}

// ===== COMANDOS =====
async function cmdList() {
  console.log('📋 Usuarios en Firebase Auth:');
  let nextPageToken;
  let total = 0;
  do {
    const result = await auth.listUsers(100, nextPageToken);
    for (const user of result.users) {
      total++;
      const claims = user.customClaims || {};
      const role = claims.admin ? '🔴 Admin' : (claims.groupAssigned ? `🟢 Encargado (${claims.groupAssigned}${claims.faenaAssigned ? ` / ${claims.faenaAssigned}` : ''})` : '⚪ Sin rol');
      console.log(`  ${user.email} (${user.uid}) — ${role}`);
      if (Object.keys(claims).length) printClaims(claims);
    }
    nextPageToken = result.pageToken;
  } while (nextPageToken);
  console.log(`\nTotal: ${total} usuarios`);
}

async function cmdAdd(email, options) {
  const user = await getUserByEmail(email);
  if (user) {
    console.log(`⚠️  Usuario ya existe: ${email} (${user.uid})`);
  } else {
    const newUser = await auth.createUser({ email, emailVerified: false, disabled: false });
    console.log(`✅ Usuario creado: ${email} (${newUser.uid})`);
  }

  const claims = {};
  if (options.admin) claims.admin = true;
  if (options.group) claims.groupAssigned = options.group;
  if (options.faena) claims.faenaAssigned = options.faena;

  if (Object.keys(claims).length === 0) {
    console.log('ℹ️  No se asignaron claims (usa --admin, --group, --faena)');
    return;
  }

  await auth.setCustomUserClaims(user?.uid || (await getUserByEmail(email)).uid, claims);
  console.log('✅ Custom claims actualizados:');
  printClaims(claims);

  // También guardar en userRoles local (para referencia en app)
  const userRef = db.collection('_metadata').doc('userRoles');
  await userRef.set({ [email]: claims }, { merge: true });
  console.log('✅ Guardado en _metadata/userRoles para referencia local');
}

async function cmdRemove(email) {
  const user = await getUserByEmail(email);
  if (!user) return console.log(`❌ Usuario no encontrado: ${email}`);

  await auth.deleteUser(user.uid);
  console.log(`🗑️ Usuario eliminado: ${email}`);

  // Limpiar de _metadata/userRoles
  const userRef = db.collection('_metadata').doc('userRoles');
  const snap = await userRef.get();
  if (snap.exists) {
    const data = snap.data();
    delete data[email];
    await userRef.set(data);
    console.log('✅ Eliminado de _metadata/userRoles');
  }
}

async function cmdClaims(email) {
  const user = await getUserByEmail(email);
  if (!user) return console.log(`❌ Usuario no encontrado: ${email}`);

  console.log(`🔐 Claims de ${email}:`);
  printClaims(user.customClaims);
}

async function cmdSyncLocal() {
  // Sincronizar _metadata/userRoles desde Auth (útil si cambiaste claims manualmente)
  console.log('🔄 Sincronizando claims → _metadata/userRoles...');
  const userRoles = {};
  let nextPageToken;
  do {
    const result = await auth.listUsers(100, nextPageToken);
    for (const user of result.users) {
      if (user.customClaims && Object.keys(user.customClaims).length) {
        userRoles[user.email] = user.customClaims;
      }
    }
    nextPageToken = result.pageToken;
  } while (nextPageToken);

  await db.collection('_metadata').doc('userRoles').set(userRoles);
  console.log(`✅ Sincronizados ${Object.keys(userRoles)} usuarios con claims`);
}

// ===== CLI =====
const [,, command, email, ...args] = process.argv;
const options = {};
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--admin') options.admin = true;
  else if (args[i].startsWith('--group=')) options.group = args[i].split('=')[1];
  else if (args[i].startsWith('--faena=')) options.faena = args[i].split('=')[1];
}

const NEEDS_FIREBASE = ['list', 'add', 'remove', 'claims', 'sync-local'];

async function main() {
  try {
    if (NEEDS_FIREBASE.includes(command)) initFirebase();

    switch (command) {
      case 'list': await cmdList(); break;
      case 'add': if (!email) throw new Error('Falta email'); await cmdAdd(email, options); break;
      case 'remove': if (!email) throw new Error('Falta email'); await cmdRemove(email); break;
      case 'claims': if (!email) throw new Error('Falta email'); await cmdClaims(email); break;
      case 'sync-local': await cmdSyncLocal(); break;
      default:
        console.log(`
Uso: node scripts/manage-users.js <comando>

Comandos:
  list                    Lista todos los usuarios y sus claims
  add <email> [opciones]  Crea usuario y/o actualiza claims
    --admin               Marca como administrador (ve todo)
    --group="Grupo 1"     Grupo asignado (encargado)
    --faena="Chañaral"    Faena asignada (encargado)
  remove <email>          Elimina usuario de Auth
  claims <email>          Muestra claims de un usuario
  sync-local              Copia claims de Auth → _metadata/userRoles

Ejemplos:
  node scripts/manage-users.js add admin@camionesrosita.cl --admin
  node scripts/manage-users.js add enc1@camionesrosita.cl --group="Grupo 1" --faena="Chañaral"
  node scripts/manage-users.js add enc2@camionesrosita.cl --group="Tocopilla"
`);
    }
  } catch (e) {
    console.error('❌ Error:', e.message);
    process.exit(1);
  }
}

main();