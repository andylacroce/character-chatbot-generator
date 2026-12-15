/**
 * Generates public/openapi.json from @swagger JSDoc comments in src/app/api/<route>/route.ts.
 *
 * Runs at dev/build time (see predev/build in package.json) rather than reading
 * route source at request time: Vercel's serverless bundler doesn't reliably ship
 * raw .ts source alongside compiled output, so a runtime scanner (e.g.
 * next-swagger-doc) can silently return an empty spec in production. Writing a
 * static JSON file into /public sidesteps that — public/ is always served as-is.
 */

const fs = require("fs");
const path = require("path");
const swaggerJsdoc = require("swagger-jsdoc");

const pkg = require("../package.json");

const spec = swaggerJsdoc({
  definition: {
    openapi: "3.0.3",
    info: {
      title: "Portrayal API",
      version: pkg.version,
      description:
        "Server-side API for Portrayal. Same-origin browser requests are allowed " +
        "automatically; external callers must send an `x-api-key` header. " +
        "Origin checks are CSRF protection, not user authentication. Endpoints that " +
        "act on a user's data additionally require a signed-in session (browser " +
        "cookie) or a mobile `Authorization: Bearer` token.",
    },
    servers: [{ url: "/api" }],
    components: {
      parameters: {
        Game: {
          name: "game",
          in: "path",
          required: true,
          description:
            'Which guessing game: "guess-who" (chat with a mystery character) or ' +
            '"guess-who-next" (chat with a named character who steers toward a hidden one).',
          schema: { type: "string", enum: ["guess-who", "guess-who-next"] },
        },
      },
      securitySchemes: {
        BearerAuth: {
          type: "http",
          scheme: "bearer",
          description: "Mobile session token from the mobile sign-in flow.",
        },
        ApiKeyAuth: {
          type: "apiKey",
          in: "header",
          name: "x-api-key",
          description:
            "Required for requests from origins other than localhost or the " +
            "app's own deployment.",
        },
      },
    },
    security: [{ ApiKeyAuth: [] }],
  },
  // swagger-jsdoc's glob resolution doesn't match backslash-separated paths, so
  // force forward slashes regardless of platform. Recursive (**) so nested routes
  // like src/app/api/admin/stats/route.ts are picked up too, not just the top level.
  apis: [path.join(__dirname, "..", "src", "app", "api", "**", "*.ts").split(path.sep).join("/")],
});

const outPath = path.join(__dirname, "..", "public", "openapi.json");
fs.writeFileSync(outPath, JSON.stringify(spec, null, 2) + "\n", "utf8");

const pathCount = Object.keys(spec.paths || {}).length;
console.log(`Generated ${outPath} (${pathCount} documented paths)`);
