const path=require('path'),fs=require('fs');
const dir=path.join(__dirname,'com.liveflow.captions');
fs.copyFileSync(path.resolve(__dirname,'../script/canvas_asr.py'),path.join(dir,'canvas_asr.py'));
require('../web/node_modules/esbuild').buildSync({entryPoints:[path.resolve(__dirname,'../web/src/canvas/PrEditor.jsx')],bundle:true,loader:{'.svg':'dataurl'},platform:'browser',format:'iife',target:'chrome99',minify:true,legalComments:'eof',outfile:path.join(dir,'editor.js'),define:{'process.env.NODE_ENV':'"production"'}});
