'use strict';
// Phục hồi toàn bộ dữ liệu từ bản sao lưu JSON. Dừng server trước khi chạy.
const fs=require('node:fs'),path=require('node:path'),{Store}=require('./lib/db');
const source=process.argv[2];
if(!source)throw Error('Usage: npm run restore -- path/to/backup.json (stop server first)');
const s=JSON.parse(fs.readFileSync(source,'utf8'));
Store.validate(s);
const store=new Store(process.env.DATA_DIR||path.join(__dirname,'data'));
try{console.log('Restored '+store.importStore(s)+' tournaments');}finally{store.close();}
