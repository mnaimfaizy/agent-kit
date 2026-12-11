import assert from "node:assert/strict";
import { GREETINGS } from "./greetings.mjs";

assert.ok(GREETINGS.includes("hello"));
