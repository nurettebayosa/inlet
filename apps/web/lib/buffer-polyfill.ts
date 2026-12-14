// smart-account-kit uses Node's global Buffer; browsers have none.
import { Buffer } from "buffer";
const g = globalThis as unknown as { Buffer?: typeof Buffer };
g.Buffer ??= Buffer;
