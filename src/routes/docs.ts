import type { Hono } from 'hono';
import { buildOpenApiDocument } from '../agave/openapi.js';
import type { AppEnv } from '../context.js';

/** Pinned Swagger UI from jsDelivr: the one HTML page the service serves (read-only API docs). */
const SWAGGER_UI = 'https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.17.14';

const DOCS_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>NetSuite connector for Agave: API</title>
  <link rel="stylesheet" href="${SWAGGER_UI}/swagger-ui.css" />
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="${SWAGGER_UI}/swagger-ui-bundle.js" crossorigin></script>
  <script>
    window.onload = () => { window.ui = SwaggerUIBundle({ url: 'openapi.json', dom_id: '#swagger-ui' }); };
  </script>
</body>
</html>`;

/** GET /openapi.json and GET /docs, registered before authMiddleware (no credentials needed). */
export function registerDocsRoutes(app: Hono<AppEnv>): void {
  let doc: Record<string, unknown> | null = null;
  app.get('/openapi.json', (c) => c.json((doc ??= buildOpenApiDocument())));
  app.get('/docs', (c) => c.html(DOCS_HTML));
}
