// Lets `node --test` import the TypeScript sources directly: the plugin's
// modules import each other without extensions ("./anchor"), which Node's
// resolver does not accept on its own. Node itself strips the types.
import { register } from "node:module";

register("./resolve-ts.mjs", import.meta.url);
