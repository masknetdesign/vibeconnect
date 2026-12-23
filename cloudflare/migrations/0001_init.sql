-- VibeConnect — schema D1 (mesmo modelo lógico da versão VPS/SQLite)
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,pass TEXT NOT NULL,salt TEXT NOT NULL DEFAULT '',
 role TEXT NOT NULL DEFAULT 'user',status TEXT NOT NULL DEFAULT 'active',adult_at TEXT,terms_version TEXT,terms_at TEXT,
 created_at TEXT NOT NULL,last_seen_at TEXT);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS profiles(user_id TEXT PRIMARY KEY,display_name TEXT NOT NULL,
 bio TEXT DEFAULT '',city TEXT DEFAULT '',state TEXT DEFAULT '',language TEXT DEFAULT 'pt-BR',interests TEXT DEFAULT '[]',
 availability TEXT DEFAULT 'available',visible INTEGER DEFAULT 1,discovery_opt_in INTEGER DEFAULT 1,avatar_data TEXT,updated_at TEXT);
CREATE TABLE IF NOT EXISTS likes(from_id TEXT,to_id TEXT,created_at TEXT,PRIMARY KEY(from_id,to_id));
CREATE TABLE IF NOT EXISTS favorites(from_id TEXT,to_id TEXT,created_at TEXT,PRIMARY KEY(from_id,to_id));
CREATE TABLE IF NOT EXISTS blocks(from_id TEXT,to_id TEXT,created_at TEXT,PRIMARY KEY(from_id,to_id));
CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY,reporter_id TEXT,reported_id TEXT,reason TEXT,details TEXT,status TEXT DEFAULT 'open',created_at TEXT,reviewed_by TEXT,reviewed_at TEXT);
CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY,user_low TEXT,user_high TEXT,created_at TEXT,last_message_at TEXT,UNIQUE(user_low,user_high));
CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,conversation_id TEXT,sender_id TEXT,body TEXT,nonce TEXT,created_at TEXT,read_at TEXT,UNIQUE(sender_id,nonce));
CREATE TABLE IF NOT EXISTS typing(conversation_id TEXT,user_id TEXT,expires_at TEXT,PRIMARY KEY(conversation_id,user_id));
CREATE TABLE IF NOT EXISTS notifications(id TEXT PRIMARY KEY,user_id TEXT,type TEXT,title TEXT,body TEXT,data TEXT,read_at TEXT,created_at TEXT);
CREATE TABLE IF NOT EXISTS calls(id TEXT PRIMARY KEY,caller_id TEXT,callee_id TEXT,kind TEXT,status TEXT,generation INTEGER DEFAULT 1,
 created_at TEXT,answered_at TEXT,ended_at TEXT,end_reason TEXT,expires_at TEXT);
CREATE TABLE IF NOT EXISTS call_signals(id INTEGER PRIMARY KEY AUTOINCREMENT,call_id TEXT,sender_id TEXT,type TEXT,payload TEXT,
 generation INTEGER,client_id TEXT,created_at TEXT,UNIQUE(sender_id,client_id));
CREATE TABLE IF NOT EXISTS password_resets(token_hash TEXT PRIMARY KEY,user_id TEXT,expires_at TEXT,used_at TEXT);
CREATE TABLE IF NOT EXISTS invites(id TEXT PRIMARY KEY,code_hash TEXT UNIQUE NOT NULL,label TEXT,created_by TEXT,
 max_uses INTEGER DEFAULT 1,uses INTEGER DEFAULT 0,expires_at TEXT,revoked_at TEXT,created_at TEXT);
CREATE TABLE IF NOT EXISTS audit(id TEXT PRIMARY KEY,actor_id TEXT,action TEXT,target_id TEXT,details TEXT,created_at TEXT);
CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id,created_at);
CREATE INDEX IF NOT EXISTS idx_sig_call ON call_signals(call_id,id);
CREATE INDEX IF NOT EXISTS idx_notif ON notifications(user_id,created_at);
