import { buildApp } from "../src/app.js";
const app = buildApp(); await app.ready();
console.log(app.printRoutes({ commonPrefix:false }));
await app.close();
