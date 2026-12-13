import Fastify from "fastify";

const app = Fastify({ logger: true });
const port = Number(process.env.PORT ?? 4317);

app.get("/health", async () => ({
  name: "GhostLink",
  status: "running"
}));

try {
  await app.listen({ host: "0.0.0.0", port });
  console.log(`GhostLink host listening on port ${port}`);
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
