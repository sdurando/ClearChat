import "fake-indexeddb/auto";
import { afterEach,expect,it,vi } from "vitest";
import { MODEL_TOKEN_PRICES,modelUsageCostCny } from "../shared/model-pricing";

const models=["deepseek-v4.1-flash-1017","qwen3.8-flash"];
afterEach(()=>{vi.unstubAllGlobals();});
it("reserves both exact model prices as unknown until the user supplies rates",()=>{
 for(const model of models){expect(MODEL_TOKEN_PRICES[`qwen/${model}`]).toBeDefined();expect(modelUsageCostCny("qwen",model,100,20)).toBeUndefined();}
 expect(modelUsageCostCny("other","qwen3.8-flash",100,20)).toBeUndefined();
});
