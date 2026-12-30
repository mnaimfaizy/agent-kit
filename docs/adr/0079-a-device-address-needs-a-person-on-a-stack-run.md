---
status: accepted
---

# A device address needs a person on a stack run

A `manual-qa` run on a `stack` target signs in only at a local address. An app on an Android emulator or a physical device often cannot reach the QA Stack that way. So a `stack` run may also use a **device address** for an installed app's API: `10.0.2.2`, the emulator's name for its host, or a private IPv4 address that one of the machine's own network interfaces holds. It goes ahead only once a person types it for that run, in chat or in an autonomous run's Dispatch Plan.

- **Code checks that the address is this machine's.** A LAN address of another machine stops, typed or not, so a slip cannot send sign-in values to a colleague's machine.
- **A file still cannot allow one.** A QA Plan passes through other people's tools, and a config outlives the network it was written on: the same LAN address can belong to another machine tomorrow. Both are text someone else may have changed, so the plan may say only that an address is needed.
- **The stack's own address stays local.** The exception covers what an installed app calls, not what the stack serves, so `run.stack.address` accepts what it did before.

## Considered Options

- **Keep refusing them, and require `adb reverse`.** Rejected. It covers Android only, and a physical iPhone has no equivalent.
- **Allow them without asking, since code can check the interfaces.** Rejected. `10.0.2.2` cannot be checked that way, and on an ordinary network it is another machine's address.
- **Allow them through a config key.** Rejected, for the reason above, and because no config key confirms a hosted address either.

## Consequences

- **`adapter.mjs host` has a new verdict, `device`.** It is separate from `local`, so a caller that accepts only `local` still refuses one.
- **Under WSL, the interfaces are WSL's own.** The Windows machine's LAN address stops there, though a device on the network would use it.
- **An autonomous run asks once, up front** ([ADR 0032](0032-autonomous-qa-handover-nothing-asked-mid-run.md)). Without an answer, the scenarios that need the address are held for a person.
