// "Nothing shows" for the delivered group: clean, with findings and
// run-not-completed give the same line, error output and exit on every later
// call, after each lasting change and each pair. The table is in
// `confidential-publisher-unsaid.mjs`. Integration: it writes temporary workspaces.

import * as publisher from "../cli/src/security/publisher.mjs";
import { fakeApi } from "./confidential-destination-fakes.mjs";
import { suite, useModules } from "./confidential-publisher-unsaid.mjs";

useModules({ publisher, fakeApi });
suite("delivered");
