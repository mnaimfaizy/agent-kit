import { totalPrice } from "../src/price.mjs";

export const invoice = (cents) => `Invoice: ${totalPrice(cents)}`;
