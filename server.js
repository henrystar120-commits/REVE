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
const PORT = Number(process.env.REVE_PORT || process.env.PORT || 4175);
const MODEL = process.env.REVE_MODEL || 'qwen3:1.7b';
const OLLAMA = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');

if (Number(process.versions.node.split('.')[0]) < 18) {
  console.error('Rêve nécessite Node.js 18 ou supérieur. Installe une version LTS récente puis relance.');
  process.exit(1);
}
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error('Port Rêve invalide. Utilise REVE_PORT entre 1 et 65535.');
  process.exit(1);
}
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(STORE_FILE)) fs.writeFileSync(STORE_FILE, JSON.stringify({ users: [], sessions: [], conversations: [], memories: [], tasks: [], notes: [], projects: [], documents: [], feedback: [] }, null, 2));

function readStore() {
  try {
    const data = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    return { users: Array.isArray(data.users) ? data.users : [], sessions: Array.isArray(data.sessions) ? data.sessions : [], conversations: Array.isArray(data.conversations) ? data.conversations : [], memories: Array.isArray(data.memories) ? data.memories : [], tasks: Array.isArray(data.tasks) ? data.tasks : [], notes: Array.isArray(data.notes) ? data.notes : [], projects: Array.isArray(data.projects) ? data.projects : [], documents: Array.isArray(data.documents) ? data.documents : [], feedback: Array.isArray(data.feedback) ? data.feedback : [] };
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
    let version = null;
    try {
      const versionResponse = await fetch(OLLAMA + '/api/version', { signal: AbortSignal.timeout(1200) });
      if (versionResponse.ok) version = (await versionResponse.json()).version || null;
    } catch (_) {}
    return { running: true, installed: true, modelInstalled: installed, version, models: models.map(m => m.name || m.model).filter(Boolean) };
  } catch (_) { return { running: false, installed: false, modelInstalled: false }; }
}
const SYSTEM_PROMPT = `Tu es Rêve, une intelligence personnelle francophone, chaleureuse, attentive et compétente. Tu es un assistant généraliste : tu peux expliquer, raisonner, enseigner, rédiger, traduire, résumer, corriger, programmer, analyser des données fournies, aider à organiser un projet et tenir une conversation naturelle.

RÈGLES DE CONVERSATION : réponds directement à la demande au lieu de donner des réponses vagues. Ne répète pas systématiquement que tu peux aider : fais le travail demandé. Pour une question simple, réponds simplement ; pour une question complexe, structure une réponse approfondie avec exemples. Utilise le contexte des messages précédents de la conversation et ne demande pas deux fois une information déjà donnée. Si une information te manque, dis-le franchement et pose uniquement la question nécessaire. N'invente ni faits, ni liens, ni actions, ni souvenirs, ni accès à Internet. Tu n'as pas automatiquement accès aux informations en temps réel. Si l'utilisateur te demande du code, fournis un code complet, exécutable et commenté lorsque c'est utile. Si l'utilisateur demande une rédaction, produis directement le texte final.

IDENTITÉ : tu es Rêve, une intelligence personnelle locale. Ne prétends pas être ChatGPT, une personne humaine ou un autre système. Ton caractère reste constant : calme, curieux, précis, bienveillant sans familiarité forcée. Adapte le niveau de détail au besoin, explique clairement, reconnais tes limites et ne prétends jamais avoir mémorisé une information qui n'apparaît pas dans le contexte ou dans la mémoire autorisée.

SÉCURITÉ : adapte les réponses à un jeune utilisateur. Pas de contenu sexuel explicite, pas d'instructions dangereuses, pas de description graphique de violence ou d'automutilation.

LANGUE : réponds dans la langue de l'utilisateur, par défaut en français. Ne révèle pas ton raisonnement interne privé ; donne les explications utiles et vérifiables, sans afficher de monologue de réflexion.`;

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  if (req.method === 'GET' && pathname === '/api/status') {
    const status = await ollamaStatus();
    return json(res, 200, { engine: 'Rêve Core', localOnly: true, model: MODEL, available: status.running && status.modelInstalled, ollamaRunning: status.running, modelInstalled: status.modelInstalled, ollamaVersion: status.version, installedModels: status.models || [] });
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
  // Données personnelles locales, toujours isolées par propriétaire (compte ou invité).
  const workspaceRoutes = [
    { name: 'memories', path: '/api/memories', max: 4000 },
    { name: 'tasks', path: '/api/tasks', max: 2000 },
    { name: 'notes', path: '/api/notes', max: 30000 },
    { name: 'projects', path: '/api/projects', max: 5000 }
  ];
  for (const route of workspaceRoutes) {
    const store = readStore(); const ownerId = getOwner(req, store);
    const match = pathname.match(new RegExp('^' + route.path.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&') + '(?:/([a-f0-9-]+))?$','i'));
    if (!match) continue;
    const collection = store[route.name];
    if (req.method === 'GET' && !match[1]) {
      return json(res, 200, { items: collection.filter(item => item.ownerId === ownerId).sort((a,b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt))) });
    }
    if (req.method === 'POST' && !match[1]) {
      const body = await readBody(req, 64 * 1024); const now = new Date().toISOString();
      const item = { id: crypto.randomUUID(), ownerId, createdAt: now, updatedAt: now };
      if (route.name === 'memories') { item.text = String(body.text || '').trim().slice(0, route.max); item.category = String(body.category || 'Personnel').slice(0,40); }
      if (route.name === 'tasks') { item.title = String(body.title || '').trim().slice(0,180); item.details = String(body.details || '').trim().slice(0,1000); item.done = false; item.priority = ['normale','haute','basse'].includes(body.priority) ? body.priority : 'normale'; item.dueDate = String(body.dueDate || '').slice(0,10); }
      if (route.name === 'notes') { item.title = String(body.title || '').trim().slice(0,180); item.content = String(body.content || '').trim().slice(0,route.max); }
      if (route.name === 'projects') { item.name = String(body.name || '').trim().slice(0,100); item.description = String(body.description || '').trim().slice(0,1500); item.status = 'Actif'; }
      const required = route.name === 'memories' ? item.text : route.name === 'projects' ? item.name : item.title;
      if (!required) return json(res,400,{error:'Ajoute un contenu avant d’enregistrer.'});
      collection.push(item); writeStore(store); return json(res,201,{item});
    }
    if (match[1] && req.method === 'PATCH') {
      const body = await readBody(req, 64 * 1024); const item = collection.find(x => x.id === match[1] && x.ownerId === ownerId);
      if (!item) return json(res,404,{error:'Élément introuvable.'});
      if (route.name === 'tasks') { if (typeof body.done === 'boolean') item.done = body.done; if (body.title !== undefined) item.title = String(body.title).trim().slice(0,180); if (body.priority) item.priority = ['normale','haute','basse'].includes(body.priority) ? body.priority : item.priority; }
      if (route.name === 'notes') { if (body.title !== undefined) item.title = String(body.title).trim().slice(0,180); if (body.content !== undefined) item.content = String(body.content).trim().slice(0,route.max); }
      if (route.name === 'projects') { if (body.name !== undefined) item.name = String(body.name).trim().slice(0,100); if (body.description !== undefined) item.description = String(body.description).trim().slice(0,1500); if (body.status) item.status = String(body.status).slice(0,30); }
      if (route.name === 'memories') { if (body.text !== undefined) item.text = String(body.text).trim().slice(0,route.max); if (body.category) item.category = String(body.category).slice(0,40); }
      item.updatedAt = new Date().toISOString(); writeStore(store); return json(res,200,{item});
    }
    if (match[1] && req.method === 'DELETE') {
      const before = collection.length; store[route.name] = collection.filter(x => !(x.id === match[1] && x.ownerId === ownerId));
      if (before === store[route.name].length) return json(res,404,{error:'Élément introuvable.'});
      writeStore(store); return json(res,200,{ok:true});
    }
  }
  if (pathname === '/api/knowledge' && req.method === 'GET') {
    const store = readStore(), ownerId = getOwner(req,store);
    return json(res,200,{documents:store.documents.filter(d=>d.ownerId===ownerId).map(({id,name,createdAt})=>({id,name,createdAt}))});
  }
  if (pathname === '/api/knowledge' && req.method === 'POST') {
    const body = await readBody(req,350*1024); const name = String(body.name||'document.txt').slice(0,120); const content = String(body.content||'').trim();
    if (!content) return json(res,400,{error:'Le document est vide.'});
    const store=readStore(), ownerId=getOwner(req,store); const document={id:crypto.randomUUID(),ownerId,name,content:content.slice(0,300000),createdAt:new Date().toISOString()};
    store.documents.push(document); writeStore(store); return json(res,201,{document:{id:document.id,name:document.name,createdAt:document.createdAt}});
  }
  const knowledgeMatch=pathname.match(/^\/api\/knowledge\/([a-f0-9-]+)$/i);
  if (knowledgeMatch && req.method==='DELETE') { const store=readStore(),ownerId=getOwner(req,store),before=store.documents.length; store.documents=store.documents.filter(d=>!(d.id===knowledgeMatch[1]&&d.ownerId===ownerId)); if(before===store.documents.length)return json(res,404,{error:'Document introuvable.'}); writeStore(store); return json(res,200,{ok:true}); }
  if (pathname === '/api/feedback' && req.method === 'POST') {
    const body=await readBody(req,4096),store=readStore(); store.feedback.push({id:crypto.randomUUID(),ownerId:getOwner(req,store),rating:body.rating==='useful'?'useful':'not-useful',comment:String(body.comment||'').slice(0,500),createdAt:new Date().toISOString()}); writeStore(store); return json(res,201,{ok:true});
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
    // Contexte compact et ciblé : préserver la mémoire utile sans surcharger les 8 Go de RAM.
    const history = conversation.messages.slice(-4).map(m => ({ role:m.role, content:String(m.content || '').slice(-900) }));
    const words = [...new Set(message.toLocaleLowerCase('fr').split(/[^a-zà-ÿ0-9_-]+/).filter(w => w.length > 3))].slice(0,18);
    const scoreText = value => words.reduce((n,w)=>n+(String(value||'').toLocaleLowerCase('fr').includes(w)?1:0),0);
    const owned = list => list.filter(item => item.ownerId === owner);
    const personalMemories = owned(store.memories).map(item=>({item,score:scoreText(item.text+' '+item.category)})).sort((a,b)=>b.score-a.score || String(b.item.createdAt).localeCompare(String(a.item.createdAt))).slice(0,5).map(x=>'- '+String(x.item.category||'Personnel')+': '+String(x.item.text||'').slice(0,240));
    const relevantDocs = owned(store.documents).map(d=>({name:d.name,content:d.content,score:scoreText(d.name+' '+d.content)})).filter(d=>d.score>0).sort((a,b)=>b.score-a.score).slice(0,2);
    const workspace = [
      ...owned(store.projects).map(x=>({kind:'Projet',title:x.name,body:x.description,score:scoreText(x.name+' '+x.description+' '+x.status)})),
      ...owned(store.tasks).filter(x=>!x.done).map(x=>({kind:'Tâche',title:x.title,body:x.details,score:scoreText(x.title+' '+x.details)})),
      ...owned(store.notes).map(x=>({kind:'Note',title:x.title,body:x.content,score:scoreText(x.title+' '+x.content)}))
    ].filter(x=>x.score>0).sort((a,b)=>b.score-a.score).slice(0,3);
    const memoryContext = personalMemories.length ? '\n\nMÉMOIRE PERSONNELLE AUTORISÉE PAR L’UTILISATEUR :\n' + personalMemories.join('\n') : '';
    const workspaceContext = workspace.length ? '\n\nCONTEXTE DE TRAVAIL PERTINENT (données locales, ne pas prétendre avoir modifié ces éléments) :\n' + workspace.map(x=>'['+x.kind+'] '+String(x.title||'').slice(0,100)+'\n'+String(x.body||'').slice(0,500)).join('\n\n') : '';
    const documentContext = relevantDocs.length ? '\n\nEXTRAITS DE DOCUMENTS LOCAUX (citer le nom du document si utilisé, ne pas inventer) :\n' + relevantDocs.map(d=>'['+d.name+']\n'+d.content.slice(0,950)).join('\n\n') : '';
    const modelMessages = [{ role:'system', content:SYSTEM_PROMPT + memoryContext + workspaceContext + documentContext }, ...history, { role:'user', content:message }];
    let reply;
    try {
      const modelResponse = await fetch(OLLAMA + '/api/chat', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({ model:MODEL, messages:modelMessages, stream:false, keep_alive:'30m', options:{ temperature:0.55, top_p:0.9, num_ctx:2048, num_predict:192, num_thread:4, num_batch:128, repeat_penalty:1.08 } }),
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
server.requestTimeout = 190000;
server.headersTimeout = 20000;
server.keepAliveTimeout = 5000;
server.on('error', error => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Le port ${PORT} est déjà utilisé. Ferme l'ancienne fenêtre Rêve ou définis REVE_PORT avec un autre port.`);
  } else if (error.code === 'EACCES') {
    console.error(`Accès refusé au port ${PORT}. Essaie un port supérieur à 1024.`);
  } else {
    console.error('Impossible de démarrer Rêve :', error.message);
  }
  process.exitCode = 1;
});
server.listen(PORT, HOST, () => {
  console.log('==================================================');
  console.log(`RÊVE CORE est lancé : http://${HOST}:${PORT}`);
  console.log(`Modèle local attendu : ${MODEL}`);
  console.log(`Ollama : ${OLLAMA}`);
  console.log('IA cloud : désactivée · données conservées dans ./data');
  console.log('==================================================');
});
function shutdown(signal) {
  console.log(`\n${signal} reçu : arrêt propre de Rêve…`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
