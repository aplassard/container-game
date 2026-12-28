// A single frozen entry lives in this worker for one game. QuickJS has its own
// WebAssembly memory. No host objects, file, network or clock APIs enter the VM.
import { QuickJS } from "quickjs-wasi";
import wasmUrl from "quickjs-wasi/quickjs.wasm?url";

async function load(source: string) {
  const response = await fetch(wasmUrl);
  if (!response.ok) throw Error("Missing runtime");
  const wasm = await WebAssembly.compile(await response.arrayBuffer());
  let until = performance.now() + 5000;
  const vm = await QuickJS.create({
    wasm,
    memoryLimit: 256 * 1024 ** 2,
    interruptHandler: () => performance.now() > until,
    wasi: (memory) => ({
      clock_time_get(_clock, _precision, ptr) {
        new DataView(memory.buffer).setBigUint64(ptr, 1n, true);
        return 0;
      },
      random_get(ptr, length) {
        new Uint8Array(memory.buffer, ptr, length).fill(1);
        return 0;
      },
      fd_write: () => 8,
    }),
  });
  const run = vm.evalCode(`(() => {
 const {parse,stringify} = JSON;
 delete globalThis.Date;
 delete globalThis.performance;
 delete globalThis.queueMicrotask;
 delete globalThis.SharedArrayBuffer;
 delete Math.random;
 const choose=Function(${JSON.stringify(`"use strict";\n${source}\nreturn decide;`)})();
 return text=>{
 const answer=stringify(choose(parse(text)));
 if(typeof answer!=="string"||answer.length>16384)throw Error();
 return answer;
 };
 })()`);
  return (input: string) => {
    // Wall-time safety limit for exhibitions. Browser scheduling is not a CPU clock.
    until = performance.now() + 1500;
    const result = vm
      .newString(input)
      .consume((arg) => vm.callFunction(run, vm.undefined, arg).consume((v) => v.toString()));
    return JSON.parse(result);
  };
}
let decide: Awaited<ReturnType<typeof load>> | undefined;
self.onmessage = async ({ data }) => {
  try {
    if (!decide) {
      decide = await load(data);
      self.postMessage({ ready: true });
    } else self.postMessage({ answer: decide(data) });
  } catch {
    self.postMessage({ failed: true });
  }
};
