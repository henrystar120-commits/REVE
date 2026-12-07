/* Rêve Core - local-only Node server. No cloud AI API is used. */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');
const HOST = process.env.REVE_HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 4175);
const MODEL = process.env.REVE_MODEL || 'qwen3:1.7b';
const OLLAMA = 'http://127.0.0.1:11434';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(STORE_FILE)) fs.writeFileSync(STORE_FILE, JSON.stringify({ users: [], sessions: [], conversations: [] }, null, 2));

function readStore() {
  try {
    const data = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    return { users: Array.isArray(data.users) ? data.users : [], sessions: Array.isArray(data.sessions) ? data.sessions : [], conversations: Array.isArray(data.conversations) ? data.conversations : [] };
  } catch (error) {
    throw new Error('Le fichier de données Rêve est illisible. Vérifie le dossier data/store.json.');
  }
}
function writeStore(store) {
  const temp = STORE_FILE + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(store, null, 2), { mode: 0o600 });
  fs.renameSync(temp, STORE_FILE);
}
function json(res, status, payload, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(JSON.stringify(payload));
}
function readBody(req, max = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let body = ''; let size = 0;
    req.on('data', chunk => { size += chunk.length; if (size > max) { reject(Object.assign(new Error('Requête trop volumineuse.'), { status: 413 })); req.destroy(); return; } body += chunk; });
    req.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch (_) { reject(Object.assign(new Error('JSON invalide.'), { status: 400 })); } });
    req.on('error', reject);
  });
}
function getCookie(req, name) {
  const raw = req.headers.cookie || '';
  const found = raw.split(';').map(s => s.trim()).find(s => s.startsWith(name + '='));
  return found ? decodeURIComponent(found.slice(name.length + 1)) : '';
}
function tokenHash(token) { return crypto.createHash('sha256').update(token).digest('hex'); }
function getUser(req, store) {
  const token = getCookie(req, 'reve_session');
  if (!token) return null;
  const hash = tokenHash(token);
  const session = store.sessions.find(item => item.tokenHash === hash && item.expiresAt > Date.now());
  return session ? store.users.find(user => user.id === session.userId) || null : null;
}
function getOwner(req, store) {
  const user = getUser(req, store);
  if (user) return 'user:' + user.id;
  const guest = String(req.headers['x-reve-guest'] || 'guest-local').slice(0, 80);
  if (!/^[a-zA-Z0-9_-]{6,80}$/.test(guest)) return 'guest:local';
  return 'guest:' + guest;
}
function createSession(user, store) {
  const token = crypto.randomBytes(32).toString('base64url');
  store.sessions = store.sessions.filter(s => s.expiresAt > Date.now());
  store.sessions.push({ tokenHash: tokenHash(token), userId: user.id, expiresAt: Date.now() + SESSION_MS });
  return 'reve_session=' + encodeURIComponent(token) + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=' + Math.floor(SESSION_MS / 1000);
}
function publicUser(user) { return { id: user.id, name: user.name, email: user.email, createdAt: user.createdAt }; }
async function ollamaStatus() {
  try {
    const response = await fetch(OLLAMA + '/api/tags', { signal: AbortSignal.timeout(1800) });
    if (!response.ok) return { running: false, installed: false, modelInstalled: false };
    const payload = await response.json();
    const models = Array.isArray(payload.models) ? payload.models : [];
    const installed = models.some(m => m.name === MODEL || m.model === MODEL || (m.name || '').startsWith(MODEL.split(':')[0] + ':'));
    return { running: true, installed: true, modelInstalled: installed, models: models.map(m => m.name || m.model).filter(Boolean) };
  } catch (_) { return { running: false, installed: false, modelInstalled: false }; }
}
const SYSTEM_PROMPT = `Tu es Rêve, une intelligence personnelle francophone, chaleureuse, attentive et compétente. Tu es un assistant généraliste : tu peux expliquer, raisonner, enseigner, rédiger, traduire, résumer, corriger, programmer, analyser des données fournies, aider à organiser un projet et tenir une conversation naturelle.

RÈGLES DE CONVERSATION : réponds directement à la demande au lieu de donner des réponses vagues. Ne répète pas systématiquement que tu peux aider : fais le travail demandé. Pour une question simple, réponds simplement ; pour une question complexe, structure une réponse approfondie avec exemples. Utilise le contexte des messages précédents de la conversation et ne demande pas deux fois une information déjà donnée. Si une information te manque, dis-le franchement et pose uniquement la question nécessaire. N'invente ni faits, ni liens, ni actions, ni souvenirs, ni accès à Internet. Tu n'as pas automatiquement accès aux informations en temps réel. Si l'utilisateur te demande du code, fournis un code complet, exécutable et commenté lorsque c'est utile. Si l'utilisateur demande une rédaction, produis directement le texte final.

IDENTITÉ : tu es Rêve. Ne prétends pas être ChatGPT, une personne humaine ou un autre système.

SÉCURITÉ : adapte les réponses à un jeune utilisateur. Pas de contenu sexuel explicite, pas d'instructions dangereuses, pas de description graphique de violence ou d'automutilation.

LANGUE : réponds dans la langue de l'utilisateur, par défaut en français. Ne révèle pas ton raisonnement interne privé ; donne les explications utiles et vérifiables, sans afficher de monologue de réflexion.`;

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  if (req.method === 'GET' && pathname === '/api/status') {
    const status = await ollamaStatus();
    return json(res, 200, { engine: 'Rêve Core', localOnly: true, model: MODEL, available: status.running && status.modelInstalled, ollamaRunning: status.running, modelInstalled: status.modelInstalled });
  }
  if (req.method === 'GET' && pathname === '/api/auth/me') {
    const store = readStore(); const user = getUser(req, store);
    return json(res, 200, { user: user ? publicUser(user) : null });
  }
  if (req.method === 'POST' && (pathname === '/api/auth/register' || pathname === '/api/auth/login')) {
    const body = await readBody(req, 32 * 1024); const store = readStore();
    const email = String(body.email || '').trim().toLowerCase(); const password = String(body.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 160) return json(res, 400, { error: 'Adresse e-mail invalide.' });
    if (password.length < 10 || password.length > 128) return json(res, 400, { error: 'Le mot de passe doit contenir entre 10 et 128 caractères.' });
    let user;
    if (pathname.endsWith('/register')) {
      const name = String(body.name || '').trim().slice(0, 36);
      if (name.length < 2) return json(res, 400, { error: 'Ajoute un nom affiché de 2 caractères minimum.' });
      if (store.users.some(u => u.email === email)) return json(res, 409, { error: 'Un compte local existe déjà avec cette adresse.' });
      const salt = crypto.randomBytes(16).toString('hex');
      const passwordHash = crypto.scryptSync(password, salt, 64).toString('hex');
      user = { id: crypto.randomUUID(), name, email, salt, passwordHash, createdAt: new Date().toISOString() };
      store.users.push(user);
    } else {
      user = store.users.find(u => u.email === email);
      if (!user) return json(res, 401, { error: 'Adresse ou mot de passe incorrect.' });
      const candidate = crypto.scryptSync(password, user.salt, 64);
      const actual = Buffer.from(user.passwordHash, 'hex');
      if (candidate.length !== actual.length || !crypto.timingSafeEqual(candidate, actual)) return json(res, 401, { error: 'Adresse ou mot de passe incorrect.' });
      store.sessions = store.sessions.filter(s => s.userId !== user.id);
    }
    const cookie = createSession(user, store); writeStore(store);
    return json(res, 200, { user: publicUser(user) }, { 'Set-Cookie': cookie });
  }
  if (req.method === 'POST' && pathname === '/api/auth/logout') {
    const store = readStore(); const token = getCookie(req, 'reve_session');
    if (token) store.sessions = store.sessions.filter(s => s.tokenHash !== tokenHash(token));
    writeStore(store);
    return json(res, 200, { ok: true }, { 'Set-Cookie': 'reve_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' });
  }
  if (req.method === 'GET' && pathname === '/api/conversations') {
    const store = readStore(); const owner = getOwner(req, store);
    const conversations = store.conversations.filter(c => c.ownerId === owner).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt)).map(c => ({ id:c.id, title:c.title, createdAt:c.createdAt, updatedAt:c.updatedAt }));
    return json(res, 200, { conversations });
  }
  if (req.method === 'POST' && pathname === '/api/conversations') {
    const body = await readBody(req, 16 * 1024); const store = readStore(); const owner = getOwner(req, store);
    const conversation = { id: crypto.randomUUID(), ownerId: owner, title: String(body.title || 'Nouvelle conversation').slice(0, 90), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages: [] };
    store.conversations.push(conversation); writeStore(store);
    return json(res, 201, { conversation: { id:conversation.id, title:conversation.title, createdAt:conversation.createdAt, updatedAt:conversation.updatedAt, messages:[] } });
  }
  const convMatch = pathname.match(/^\/api\/conversations\/([a-f0-9-]+)$/i);
  if (convMatch && req.method === 'GET') {
    const store = readStore(); const conversation = store.conversations.find(c => c.id === convMatch[1] && c.ownerId === getOwner(req, store));
    if (!conversation) return json(res, 404, { error: 'Conversation introuvable.' });
    return json(res, 200, { conversation: { id:conversation.id, title:conversation.title, createdAt:conversation.createdAt, updatedAt:conversation.updatedAt, messages:conversation.messages } });
  }
  if (convMatch && req.method === 'DELETE') {
    const store = readStore(); const owner = getOwner(req, store); const before = store.conversations.length;
    store.conversations = store.conversations.filter(c => !(c.id === convMatch[1] && c.ownerId === owner));
    if (store.conversations.length === before) return json(res, 404, { error:'Conversation introuvable.' });
    writeStore(store); return json(res, 200, { ok:true });
  }
  if (req.method === 'POST' && pathname === '/api/chat') {
    const body = await readBody(req, 64 * 1024); const message = String(body.message || '').trim();
    if (!message) return json(res, 400, { error:'Le message est vide.' });
    if (message.length > 8000) return json(res, 400, { error:'Le message dépasse la limite de 8 000 caractères.' });
    const store = readStore(); const owner = getOwner(req, store);
    let conversation = store.conversations.find(c => c.id === body.conversationId && c.ownerId === owner);
    if (!conversation) return json(res, 404, { error:'Conversation introuvable. Crée une nouvelle conversation.' });
    const aiStatus = await ollamaStatus();
    if (!aiStatus.running || !aiStatus.modelInstalled) return json(res, 503, { error:'Le modèle local n’est pas prêt.', model:MODEL, ollamaRunning:aiStatus.running, modelInstalled:aiStatus.modelInstalled });
    const history = conversation.messages.slice(-20).map(m => ({ role:m.role, content:m.content }));
    const modelMessages = [{ role:'system', content:SYSTEM_PROMPT }, ...history, { role:'user', content:message }];
    let reply;
    try {
      const modelResponse = await fetch(OLLAMA + '/api/chat', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({ model:MODEL, messages:modelMessages, stream:false, options:{ temperature:0.65, top_p:0.9, num_ctx:4096, repeat_penalty:1.08 }, think:false }),
        signal:AbortSignal.timeout(180000)
      });
      if (!modelResponse.ok) throw new Error('Le moteur local a renvoyé une erreur HTTP ' + modelResponse.status + '.');
      const result = await modelResponse.json(); reply = String(result.message && result.message.content || '').trim();
      if (!reply) throw new Error('Le modèle local n’a pas renvoyé de réponse.');
    } catch (error) {
      return json(res, 502, { error:'Le moteur local n’a pas pu produire de réponse : ' + error.message });
    }
    const now = new Date().toISOString();
    conversation.messages.push({ role:'user', content:message, createdAt:now }, { role:'assistant', content:reply, createdAt:now });
    if (conversation.messages.length === 2 && conversation.title === 'Nouvelle conversation') conversation.title = message.replace(/\s+/g,' ').slice(0,54) + (message.length > 54 ? '…' : '');
    conversation.updatedAt = now; writeStore(store);
    return json(res, 200, { reply, conversationId:conversation.id, model:MODEL });
  }
  return json(res, 404, { error:'Route API introuvable.' });
}

const mime = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.json':'application/json; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.jpg':'image/jpeg', '.ico':'image/x-icon', '.txt':'text/plain; charset=utf-8' };
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Frame-Options','DENY');
  let url;
  try { url = new URL(req.url, 'http://' + HOST + ':' + PORT); } catch (_) { return json(res,400,{error:'URL invalide.'}); }
  if (url.pathname.startsWith('/api/')) {
    try { return await handleApi(req,res,url); }
    catch (error) { console.error('[Rêve API]',error); return json(res,error.status || 500,{error:error.status ? error.message : 'Erreur interne du serveur local.'}); }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res,405,{error:'Méthode non autorisée.'});
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch (_) { return json(res,400,{error:'Chemin invalide.'}); }
  if (pathname === '/') pathname = '/index.html';
  const file = path.resolve(ROOT, '.' + pathname);
  if (!file.startsWith(ROOT + path.sep) || file.startsWith(DATA_DIR + path.sep)) return json(res,403,{error:'Accès refusé.'});
  fs.readFile(file,(err,data) => {
    if (err) return json(res,404,{error:'Fichier introuvable.'});
    res.writeHead(200,{'Content-Type':mime[path.extname(file).toLowerCase()] || 'application/octet-stream','Cache-Control':'no-store'});
    if (req.method === 'HEAD') return res.end();
    res.end(data);
  });
});
server.listen(PORT,HOST,() => console.log(`Rêve est lancé sur http://${HOST}:${PORT}\nMoteur : Rêve Core · Modèle local attendu : ${MODEL}\nAucun service IA cloud n'est appelé.`));
server.on('error', error => { console.error('Impossible de démarrer Rêve :',error.message); process.exitCode = 1; });
