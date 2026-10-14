const ts = () => new Date().toTimeString().slice(0, 8);
let verbose = false;

export const log = {
  setVerbose: (v: boolean) => (verbose = v),
  debug: (m: string) => verbose && console.log(`${ts()} DEBUG ${m}`),
  info: (m: string) => console.log(`${ts()} INFO  ${m}`),
  warn: (m: string) => console.log(`${ts()} WARN  ${m}`),
};
