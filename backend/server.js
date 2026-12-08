require("dotenv").config();
const { assertEnv } = require("./config/env");

try {
  assertEnv();
} catch (err) {
  console.error(`\n❌ ${err.message}\n`);
  process.exit(1);
}

const app = require("./app");

const PORT = Number(process.env.PORT) || 5000;
const SHUTDOWN_GRACE_MS = 10000;

// ─── Last-resort error logging ────────────────────────────────────────────────
process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason?.stack || reason);
});

// Express 5 also calls this callback on a listen error (e.g. EADDRINUSE); the
// 'error' handler below reports and exits, so only print the banner on success.
const server = app.listen(PORT, (err) => {
  if (err) return;
  console.log(`\n🐾 Integrated Animal Welfare and Rescue System — API`);
  console.log(`🚀 Server running on http://localhost:${PORT}`);
  console.log(`🌍 Environment: ${process.env.NODE_ENV || "development"}\n`);
});

// Uploads + OCR of multi-page PDFs (Flask timeout 120 s) need a generous request
// budget; headers must still arrive promptly. keepAlive above common proxy idle
// timeouts (60 s) avoids races on reused connections.
server.requestTimeout = 5 * 60 * 1000;
server.headersTimeout = 65 * 1000;
server.keepAliveTimeout = 61 * 1000;

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`❌ Port ${PORT} is already in use. Stop the other process or set PORT in backend/.env.`);
  } else {
    console.error("❌ Server error:", err);
  }
  process.exit(1);
});

// ─── Graceful shutdown ────────────────────────────────────────────────────────
let shuttingDown = false;
const shutdown = (signal, exitCode = 0) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${signal} received — closing server...`);
  server.close(() => {
    console.log("Server closed.");
    process.exit(exitCode);
  });
  server.closeIdleConnections?.();
  // Don't hang forever on long-running requests (OCR, uploads).
  setTimeout(() => {
    console.error("Forcing exit: requests still open after grace period.");
    process.exit(exitCode || 1);
  }, SHUTDOWN_GRACE_MS).unref();
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

// State may be corrupt after an uncaught exception: log, then exit cleanly.
process.on("uncaughtException", (err) => {
  console.error("Uncaught exception:", err?.stack || err);
  shutdown("uncaughtException", 1);
});
