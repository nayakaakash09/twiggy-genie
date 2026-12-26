import "dotenv/config";
import { createApp } from "./app.js";

const port = Number(process.env.PORT ?? 3000);
const app = await createApp();

const server = app.listen(port, () => {
  console.log(`Twiggy Genie API listening on port ${port}`);
});

async function shutdown(signal) {
  console.log(`${signal} received; closing Twiggy Genie`);
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  await app.locals.close();
}

process.once("SIGINT", () => shutdown("SIGINT").catch((error) => {
  console.error("Shutdown failed:", error);
  process.exitCode = 1;
}));
process.once("SIGTERM", () => shutdown("SIGTERM").catch((error) => {
  console.error("Shutdown failed:", error);
  process.exitCode = 1;
}));
