
import fs from "fs";
import path from "path";
import express from "express";
import cors from "cors";
import { fileURLToPath } from "url";

import pkg from "pg";
const { Pool } = pkg;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static("public"));

const hasPgEnv = !!(process.env.DATABASE_URL || process.env.PGHOST || process.env.PGUSER);
const DB_MODE = hasPgEnv ? "postgres" : "sqlite";

// ---------- POSTGRES IMPLEMENTATION ----------
const pgApi = () => {
  const pool = process.env.DATABASE_URL
    ? new Pool({
        connectionString: process.env.DATABASE_URL,
        ssl: { rejectUnauthorized: false },
      })
    : new Pool({
        user: process.env.PGUSER || "postgres",
        host: process.env.PGHOST || "localhost",
        database: process.env.PGDATABASE || "bibloteka",
        password: process.env.PGPASSWORD || "sekret",
        port: process.env.PGPORT ? Number(process.env.PGPORT) : 5432,
        ssl: process.env.PGSSL === "require" ? { rejectUnauthorized: false } : undefined,
      });

  return {
    health: async () => { await pool.query("SELECT 1"); return { ok: true }; },
    searchBooks: async (q) => {
      if (q) {
        const like = `%${q}%`;
        const r = await pool.query("SELECT * FROM books WHERE title ILIKE $1 OR author ILIKE $1 ORDER BY created_at DESC", [like]);
        return r.rows;
      }
      return (await pool.query("SELECT * FROM books ORDER BY created_at DESC")).rows;
    },
    addBookWithInventory: async (payload) => {
      const { title, author, cover_url, description, quantity, price, owner_name, owner_phone, owner_email } = payload;
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const b = await client.query("INSERT INTO books (title, author, cover_url, description) VALUES ($1,$2,$3,$4) RETURNING *",
          [title, author || null, cover_url || null, description || null]);
        const book = b.rows[0];
        if ((quantity ?? 0) || (price ?? 0)) {
          await client.query("INSERT INTO inventory (book_id, quantity, price, owner_name, owner_phone, owner_email) VALUES ($1,$2,$3,$4,$5,$6)",
            [book.id, Number(quantity)||0, price?Number(price):null, owner_name, owner_phone, owner_email]);
          await client.query("INSERT INTO notifications (type, book_id, message) VALUES ($1,$2,$3)",
            ["sell", book.id, `${owner_name} ofroi librin '${title}' për ${price||0} lekë (${quantity||0} copë)`]);
        }
        await client.query("COMMIT");
        return book;
      } catch (e) {
        await client.query("ROLLBACK"); throw e;
      } finally {
        client.release();
      }
    },
    addInventory: async ({ book_id, quantity, price, owner_name, owner_phone, owner_email }) => {
      const b = await pool.query("SELECT title FROM books WHERE id=$1", [Number(book_id)]);
      if (!b.rows.length) throw new Error("Libri nuk u gjet.");
      const title = b.rows[0].title;
      const r = await pool.query(
        "INSERT INTO inventory (book_id, quantity, price, owner_name, owner_phone, owner_email) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *",
        [Number(book_id), Number(quantity)||0, price?Number(price):null, owner_name, owner_phone, owner_email]);
      await pool.query("INSERT INTO notifications (type, book_id, message) VALUES ($1,$2,$3)",
        ["sell", Number(book_id), `${owner_name} rifreskoi ofertën për '${title}' (${quantity||0} copë, ${price||0} lekë)`]);
      return r.rows[0];
    },
    listInventory: async () => {
      const r = await pool.query(`
        SELECT i.*, b.title, b.author, b.cover_url
        FROM inventory i
        JOIN books b ON i.book_id = b.id
        ORDER BY i.created_at DESC
      `);
      return r.rows;
    },
    bookDetails: async (id) => {
      const b = await pool.query("SELECT * FROM books WHERE id=$1", [Number(id)]);
      if (!b.rows.length) return null;
      const inv = await pool.query("SELECT * FROM inventory WHERE book_id=$1 ORDER BY created_at DESC", [Number(id)]);
      return { book: b.rows[0], inventory: inv.rows };
    },
    listComments: async (book_id) => (await pool.query("SELECT * FROM comments WHERE book_id = $1 ORDER BY created_at DESC", [Number(book_id)])).rows,
    addComment: async ({ book_id, user_name, content }) => (await pool.query(
      "INSERT INTO comments (book_id, user_name, content) VALUES ($1,$2,$3) RETURNING *",
      [Number(book_id), user_name, content])).rows[0],
    notifyBuy: async ({ book_id, title, requester_name }) => {
      let effectiveTitle = title;
      if (book_id) {
        const r = await pool.query("SELECT title FROM books WHERE id=$1", [Number(book_id)]);
        if (r.rows.length) effectiveTitle = r.rows[0].title;
      }
      return (await pool.query("INSERT INTO notifications (type, book_id, message) VALUES ($1,$2,$3) RETURNING *",
        ["buy", book_id?Number(book_id):null, `${requester_name} po kërkon librin '${effectiveTitle || "i panjohur"}'`])).rows[0];
    },
    listNotifications: async () => (await pool.query("SELECT * FROM notifications ORDER BY created_at DESC LIMIT 20")).rows
  };
};

// ---------- SQLITE IMPLEMENTATION ----------
const sqliteApi = async () => {
  let Database;
  try { ({ default: Database } = await import("better-sqlite3")); } 
  catch (e) {
    throw new Error("better-sqlite3 nuk u instalua. Përdor Node 20 ose kaloni në Postgres (vendosni DATABASE_URL).");
  }
  const DB_FILE = process.env.DB_FILE || path.join(__dirname, "data", "bibloteka.db");
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  const db = new Database(DB_FILE);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(`
  CREATE TABLE IF NOT EXISTS books (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    author TEXT,
    cover_url TEXT,
    description TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS inventory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id INTEGER NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 0,
    price REAL,
    owner_name TEXT NOT NULL,
    owner_phone TEXT NOT NULL,
    owner_email TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(book_id) REFERENCES books(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id INTEGER NOT NULL,
    user_name TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(book_id) REFERENCES books(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT CHECK (type IN ('sell','buy')),
    book_id INTEGER,
    message TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(book_id) REFERENCES books(id) ON DELETE SET NULL
  );
  `);

  return {
    health: () => ({ ok: true }),
    searchBooks: (q) => {
      if (q) {
        const like = `%${q}%`;
        return db.prepare("SELECT * FROM books WHERE title LIKE ? OR author LIKE ? ORDER BY created_at DESC").all(like, like);
      }
      return db.prepare("SELECT * FROM books ORDER BY created_at DESC").all();
    },
    addBookWithInventory: (payload) => {
      const { title, author, cover_url, description, quantity, price, owner_name, owner_phone, owner_email } = payload;
      const insertBook = db.prepare("INSERT INTO books (title, author, cover_url, description) VALUES (?, ?, ?, ?)");
      const insertInv  = db.prepare("INSERT INTO inventory (book_id, quantity, price, owner_name, owner_phone, owner_email) VALUES (?, ?, ?, ?, ?, ?)");
      const insertNotif= db.prepare("INSERT INTO notifications (type, book_id, message) VALUES (?, ?, ?)");
      const trx = db.transaction(() => {
        const info = insertBook.run(title, author || null, cover_url || null, description || null);
        const bookId = info.lastInsertRowid;
        if ((quantity ?? 0) || (price ?? 0)) {
          insertInv.run(bookId, Number(quantity)||0, price?Number(price):null, owner_name, owner_phone, owner_email);
          insertNotif.run("sell", bookId, `${owner_name} ofroi librin '${title}' për ${price||0} lekë (${quantity||0} copë)`);
        }
        return db.prepare("SELECT * FROM books WHERE id=?").get(bookId);
      });
      return trx();
    },
    addInventory: ({ book_id, quantity, price, owner_name, owner_phone, owner_email }) => {
      const book = db.prepare("SELECT title FROM books WHERE id=?").get(Number(book_id));
      if (!book) throw new Error("Libri nuk u gjet.");
      const info = db.prepare("INSERT INTO inventory (book_id, quantity, price, owner_name, owner_phone, owner_email) VALUES (?, ?, ?, ?, ?, ?)")
        .run(Number(book_id), Number(quantity)||0, price?Number(price):null, owner_name, owner_phone, owner_email);
      db.prepare("INSERT INTO notifications (type, book_id, message) VALUES (?, ?, ?)")
        .run("sell", Number(book_id), `${owner_name} rifreskoi ofertën për '${book.title}' (${quantity||0} copë, ${price||0} lekë)`);
      return db.prepare("SELECT * FROM inventory WHERE id=?").get(info.lastInsertRowid);
    },
    listInventory: () => db.prepare(`
      SELECT i.*, b.title, b.author, b.cover_url
      FROM inventory i
      JOIN books b ON i.book_id = b.id
      ORDER BY i.created_at DESC
    `).all(),
    bookDetails: (id) => {
      const book = db.prepare("SELECT * FROM books WHERE id=?").get(Number(id));
      if (!book) return null;
      const stock = db.prepare("SELECT * FROM inventory WHERE book_id=? ORDER BY created_at DESC").all(Number(id));
      return { book, inventory: stock };
    },
    listComments: (book_id) => db.prepare("SELECT * FROM comments WHERE book_id = ? ORDER BY created_at DESC").all(Number(book_id)),
    addComment: ({ book_id, user_name, content }) => {
      const info = db.prepare("INSERT INTO comments (book_id, user_name, content) VALUES (?, ?, ?)").run(Number(book_id), user_name, content);
      return db.prepare("SELECT * FROM comments WHERE id=?").get(info.lastInsertRowid);
    },
    notifyBuy: ({ book_id, title, requester_name }) => {
      let effectiveTitle = title;
      if (book_id) {
        const b = db.prepare("SELECT title FROM books WHERE id=?").get(Number(book_id));
        if (b) effectiveTitle = b.title;
      }
      const info = db.prepare("INSERT INTO notifications (type, book_id, message) VALUES (?, ?, ?)")
        .run("buy", book_id?Number(book_id):null, `${requester_name} po kërkon librin '${effectiveTitle || "i panjohur"}'`);
      return db.prepare("SELECT * FROM notifications WHERE id=?").get(info.lastInsertRowid);
    },
    listNotifications: () => db.prepare("SELECT * FROM notifications ORDER BY created_at DESC LIMIT 20").all()
  };
};

const api = DB_MODE === "postgres" ? pgApi() : await sqliteApi();

// Routes
app.get("/api/health", async (_req, res) => {
  try { const h = await api.health(); res.json({ ...h, mode: DB_MODE }); }
  catch (e) { res.status(500).json({ ok:false, error: e.message, mode: DB_MODE }); }
});

app.get("/api/books", async (req, res) => {
  try { res.json(await api.searchBooks((req.query.q||"").toString().trim())); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post("/api/books", async (req, res) => {
  try {
    const { title, owner_name, owner_phone, owner_email } = req.body;
    if (!title || !owner_name || !owner_phone || !owner_email) return res.status(400).json({ error: "Titulli dhe të dhënat e pronarit janë të detyrueshme." });
    res.json(await api.addBookWithInventory(req.body));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post("/api/inventory", async (req, res) => {
  try { res.json(await api.addInventory(req.body)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/inventory", async (_req, res) => {
  try { res.json(await api.listInventory()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/books/:id", async (req, res) => {
  try {
    const data = await api.bookDetails(req.params.id);
    if (!data) return res.status(404).json({ error: "Not found" });
    res.json(data);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/comments/:book_id", async (req, res) => {
  try { res.json(await api.listComments(req.params.book_id)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post("/api/comments", async (req, res) => {
  try {
    const { book_id, user_name, content } = req.body;
    if (!book_id || !user_name || !content) return res.status(400).json({ error: "Të gjitha fushat janë të detyrueshme." });
    res.json(await api.addComment(req.body));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post("/api/notify/buy", async (req, res) => {
  try {
    const { requester_name, book_id, title } = req.body;
    if (!requester_name || (!book_id && !title)) return res.status(400).json({ error: "Kërkuesi dhe (book_id ose title) janë të detyrueshme." });
    res.json(await api.notifyBuy(req.body));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;
app.listen(PORT, () => console.log(`🚀 Bibloteka running on http://0.0.0.0:${PORT} (mode=${DB_MODE})`));
