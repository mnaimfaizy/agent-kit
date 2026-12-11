import { price } from "../src/price.mjs";

export const invoice = (cents) => `Invoice: ${price(cents)}`;
