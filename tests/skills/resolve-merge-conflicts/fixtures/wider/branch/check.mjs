import assert from "node:assert/strict";
import { invoice } from "./lib/invoice.mjs";

assert.equal(invoice(2), "Invoice: 4");
