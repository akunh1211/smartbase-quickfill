const fs=require('fs');const src=fs.readFileSync(require('path').join(__dirname,'..','smartbase-quickfill.user.js'),'utf8');
const a=src.indexOf('function detectAssignErrors');const b=src.indexOf('function describeAssignErrors');
const fn=src.slice(a,b);
function mk(txt,cls){return {children:{length:0},closest:()=>null,textContent:txt,className:cls||'',matches:()=>false};}
global.document={querySelectorAll:()=>[mk('הרכב נמצא כרגע במשימה ולכן לא ניתן לשבץ אותו'),mk('לא ניתן לשבץ הנהג במשימה אחרת'),mk('לא ניתן לשבץ מפקד המשימה במשימה אחרת'),mk('שם מלא')]};
global.isVisible=()=>true;
const d=eval('('+fn.replace('function detectAssignErrors','function')+')');
const r=d();console.log(r.map(x=>x.kind).join(','));
if(r.map(x=>x.kind).join(',')!=='vehicle,driver,cmd')process.exit(1);
console.log('PASS: assign-error detection (vehicle, driver, commander wording)');
