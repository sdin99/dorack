// Non-TTY docker exec only. No diagnostics or public TCP port.
import {connect} from "node:net";
const role=process.argv[2];
if(process.env.MCP_WINDOWS_TEST!=="1" || process.stdin.isTTY ||
   !["register","complete","read","control"].includes(role)) process.exit(1);
const socket=connect("/tmp/dorack-win/"+role);
const fail=()=>process.exit(1);
setTimeout(fail,14000).unref();
for(const stream of [process.stdin,process.stdout,socket]) stream.on("error",fail);
socket.on("end",()=>process.stdin.destroy());
process.stdin.pipe(socket).pipe(process.stdout);
