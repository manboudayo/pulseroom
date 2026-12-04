// [役割] 曲とジョブを MySQL に保存・読み込みする（store.mjs から使う）
// Managed MySQL persistence for PulseRoom.
// Implements connection pool idle eviction (<340s per platform policy) and one-shot reconnect retry.
import mysql from "mysql2/promise";

const RETRYABLE_CODES = new Set([
  "PROTOCOL_CONNECTION_LOST",
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "ER_CLIENT_INTERACTION_TIMEOUT",
]);

function isRetryable(error) {
  if (!error) return false;
  if (RETRYABLE_CODES.has(error.code)) return true;
  const msg = String(error.message ?? "");
  return /connection lost|closed state|server has gone away|econnreset/i.test(msg);
}

export function buildMySqlPoolConfig(databaseUrl) {
  const parsed = new URL(databaseUrl);
  const sslParam = parsed.searchParams.get("ssl") ?? parsed.searchParams.get("ssl-mode") ?? parsed.searchParams.get("sslmode");
  const isLocalHost = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
  let ssl;
  if (sslParam === "false" || sslParam === "disabled" || sslParam === "0") {
    ssl = undefined;
  } else if (sslParam || !isLocalHost) {
    ssl = { rejectUnauthorized: false };
  }
  return {
    host: parsed.hostname,
    port: Number(parsed.port || 3306),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: parsed.pathname.replace(/^\/+/, ""),
    ssl,
    waitForConnections: true,
    connectionLimit: 6,
    maxIdle: 2,
    idleTimeout: 240_000,
    enableKeepAlive: true,
    keepAliveInitialDelay: 30_000,
    charset: "utf8mb4",
  };
}

export function createMySqlStore(databaseUrl, { poolFactory } = {}) {
  const data = { songs: [], jobs: [] };
  const pool = poolFactory ? poolFactory(databaseUrl) : mysql.createPool(buildMySqlPoolConfig(databaseUrl));
  let writeQueue = Promise.resolve();

  async function withRetry(fn) {
    try {
      return await fn();
    } catch (error) {
      if (!isRetryable(error)) throw error;
      return await fn();
    }
  }

  async function ensureSchema() {
    await withRetry(async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS pulseroom_schema_migrations (
          version INT NOT NULL PRIMARY KEY,
          applied_at VARCHAR(64) NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS pulseroom_songs (
          id VARCHAR(128) NOT NULL PRIMARY KEY,
          client_project_id VARCHAR(128) NULL,
          title VARCHAR(255) NOT NULL,
          updated_at VARCHAR(64) NOT NULL,
          payload LONGTEXT NOT NULL,
          INDEX idx_pulseroom_songs_client_project (client_project_id),
          INDEX idx_pulseroom_songs_updated (updated_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS pulseroom_jobs (
          id VARCHAR(128) NOT NULL PRIMARY KEY,
          song_id VARCHAR(128) NOT NULL,
          status VARCHAR(32) NOT NULL,
          updated_at VARCHAR(64) NOT NULL,
          payload LONGTEXT NOT NULL,
          INDEX idx_pulseroom_jobs_song_id (song_id),
          INDEX idx_pulseroom_jobs_status (status)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      await pool.query(
        `INSERT IGNORE INTO pulseroom_schema_migrations (version, applied_at) VALUES (1, ?)`,
        [new Date().toISOString()],
      );
    });
  }

  return {
    kind: "mysql",
    data,
    async load() {
      await ensureSchema();
      const [songRows, jobRows] = await withRetry(async () => {
        const [s] = await pool.query(`SELECT payload FROM pulseroom_songs ORDER BY updated_at ASC`);
        const [j] = await pool.query(`SELECT payload FROM pulseroom_jobs ORDER BY updated_at ASC`);
        return [s, j];
      });
      data.songs = Array.isArray(songRows)
        ? songRows.map((row) => JSON.parse(String(row.payload))).filter(Boolean)
        : [];
      data.jobs = Array.isArray(jobRows)
        ? jobRows.map((row) => JSON.parse(String(row.payload))).filter(Boolean)
        : [];
    },

    persist() {
      const songsSnapshot = data.songs.map((song) => ({
        id: String(song.id),
        clientProjectId: song.clientProjectId ? String(song.clientProjectId) : null,
        title: String(song.title ?? "未命名曲").slice(0, 255),
        updatedAt: String(song.updatedAt ?? new Date().toISOString()),
        payload: JSON.stringify(song),
      }));
      const jobsSnapshot = data.jobs.map((job) => ({
        id: String(job.id),
        songId: String(job.songId ?? ""),
        status: String(job.status ?? "queued").slice(0, 32),
        updatedAt: String(job.updatedAt ?? new Date().toISOString()),
        payload: JSON.stringify(job),
      }));

      writeQueue = writeQueue.then(() =>
        withRetry(async () => {
          const conn = await pool.getConnection();
          try {
            await conn.beginTransaction();

            if (songsSnapshot.length === 0) {
              await conn.query(`DELETE FROM pulseroom_songs`);
            } else {
              for (const s of songsSnapshot) {
                await conn.query(
                  `INSERT INTO pulseroom_songs (id, client_project_id, title, updated_at, payload)
                   VALUES (?, ?, ?, ?, ?)
                   ON DUPLICATE KEY UPDATE
                     client_project_id = VALUES(client_project_id),
                     title = VALUES(title),
                     updated_at = VALUES(updated_at),
                     payload = VALUES(payload)`,
                  [s.id, s.clientProjectId, s.title, s.updatedAt, s.payload],
                );
              }
              const ids = songsSnapshot.map((s) => s.id);
              const placeholders = ids.map(() => "?").join(",");
              await conn.query(`DELETE FROM pulseroom_songs WHERE id NOT IN (${placeholders})`, ids);
            }

            if (jobsSnapshot.length === 0) {
              await conn.query(`DELETE FROM pulseroom_jobs`);
            } else {
              for (const j of jobsSnapshot) {
                await conn.query(
                  `INSERT INTO pulseroom_jobs (id, song_id, status, updated_at, payload)
                   VALUES (?, ?, ?, ?, ?)
                   ON DUPLICATE KEY UPDATE
                     song_id = VALUES(song_id),
                     status = VALUES(status),
                     updated_at = VALUES(updated_at),
                     payload = VALUES(payload)`,
                  [j.id, j.songId, j.status, j.updatedAt, j.payload],
                );
              }
              const ids = jobsSnapshot.map((j) => j.id);
              const placeholders = ids.map(() => "?").join(",");
              await conn.query(`DELETE FROM pulseroom_jobs WHERE id NOT IN (${placeholders})`, ids);
            }

            await conn.commit();
          } catch (error) {
            await conn.rollback().catch(() => undefined);
            throw error;
          } finally {
            conn.release();
          }
        }),
      );
      return writeQueue;
    },

    async close() {
      await writeQueue.catch(() => undefined);
      await pool.end();
    },
  };
}
