import { describeStoreContract } from "./contract.test.shared.js";
import { MemoryStore } from "./memory.js";

describeStoreContract("MemoryStore", async () => new MemoryStore());
