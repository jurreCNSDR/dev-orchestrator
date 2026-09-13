#!/bin/sh
exec node -e 'process.on("SIGTERM",()=>{});require("node:fs").writeFileSync("tool-ready",String(process.pid));console.log("CHILD_READY");setInterval(()=>{},1000)'
