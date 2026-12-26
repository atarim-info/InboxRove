import process from "node:process";
import { startMockApi } from "../packages/test-kit/dist/index.js";

const { url } = await startMockApi(Number(process.env.API_MOCK_PORT ?? "3100"));
process.stdout.write(`Mock API: ${url}. It accepts any password except "wrong-password".\n`);
