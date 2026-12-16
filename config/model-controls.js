const defaults=require('../shared/model-defaults.json');
function effectiveLimits(overrides){
  const result={...defaults,...overrides};
  result.output=Math.min(result.output,result.context-1);
  return result;
}
const ranges={context:[1024,2000000],output:[1,1000000],parallel:[1,100],timeout:[1,3600]};
function limits(raw={}){
  const result={};
  for(const [k,[min,max]] of Object.entries(ranges)){
    if(raw?.[k]==null||raw[k]==='')continue;
    const n=Number(raw[k]);
    if(!Number.isInteger(n)||n<min||n>max)throw Object.assign(Error('模型参数 '+k+' 应在 '+min+' 至 '+max+' 之间'),{status:400});
    result[k]=n;
  }
  if(result.output!==undefined&&result.context!==undefined&&result.output>=result.context)throw Object.assign(Error('输出上限必须小于上下文容量'),{status:400});
  if(['off','normal','deep'].includes(raw?.reasoning))result.reasoning=raw.reasoning;
  if(typeof raw?.fallback==='string'&&raw.fallback)result.fallback=raw.fallback.slice(0,200);
  return result;
}
function discovered(item){
  const raw={context:item.context_length??item.inputTokenLimit??item.max_input_tokens,
    output:item.top_provider?.max_completion_tokens??item.outputTokenLimit??item.max_output_tokens??item.max_completion_tokens};
  for(const k of Object.keys(raw))if(!Number.isInteger(raw[k])||raw[k]<ranges[k][0]||raw[k]>ranges[k][1])delete raw[k];
  if(raw.output>=raw.context)delete raw.output;
  return raw;
}
const pools=new Map();
async function limited(source,fn){
  const max=source.limits?.parallel;
  if(!max)return fn();
  const key=JSON.stringify([source.id,source.modelId]);
  const pool=pools.get(key)||{active:0,waiting:[]};
  pools.set(key,pool);
  if(pool.active>=max)await new Promise(resolve=>pool.waiting.push(resolve));
  else pool.active++;
  try{return await fn();}
  finally{
    if(pool.waiting.length)pool.waiting.shift()();
    else if(!--pool.active)pools.delete(key);
  }
}
function outputBudget(source,requested,text){
  const l=source.limits||{};
  let n=Math.min(requested||Infinity,l.output||Infinity);
  if(l.context){
    const remaining=l.context-Buffer.byteLength(text,'utf8')-128;
    if(remaining<1)throw Error('输入超过模型上下文预算，请减少单次输入');
    n=Math.min(n,remaining);
  }
  return Number.isFinite(n)?n:requested;
}
function reasoning(source,id,mode){
  if(mode==='off'||(mode==='normal'&&/deepseek/i.test(id))){
    if(/^https:\/\/api\.deepseek\.com(?:\/|$)/i.test(source.baseUrl))return {thinking:{type:'disabled'}};
    if(/deepseek/i.test(id)||/openrouter\.ai/i.test(source.baseUrl))return {reasoning:{effort:'none'}};
    if(/gpt-5/i.test(id))return {reasoning_effort:'none'};
  }
  return {};
}
async function run(source,capability,taskId,fn){
  const call=m=>limited(m,()=>{
    if(taskId)require('../utils/cancellation').throwIfCancelled(taskId);
    return fn(m);
  });
  try{return await call(source);}
  catch(e){
    const fallback=source.models?.find(x=>x.id===source.limits?.fallback&&x.id!==source.modelId&&x.capabilities.includes(capability));
    const status=e.response?.status||e.status;
    if(!fallback||!(status===429||status>=500||[400,404].includes(status)||['ETIMEDOUT','ECONNABORTED','ECONNRESET','LLM_EMPTY','LLM_OUTPUT_LIMIT'].includes(e.code)||/模型没有返回有效文本/.test(e.message)))throw e;
    if(taskId)require('../utils/logger').warn('主模型调用失败，切换至同源备用模型',taskId);
    return call({...source,model:fallback.id,modelId:fallback.id,limits:effectiveLimits(fallback.limits),reasoningMode:fallback.limits?.reasoning||'normal'});
  }
}
module.exports={effectiveLimits,limits,discovered,limited,outputBudget,run,reasoning};
