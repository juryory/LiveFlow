const providers=require('../../config/aiProviderAdapters');
const ai=require('../../config/ai');
const {settingsStore}=require('../../config/settingsStore');
const {parameterOverrides}=require('./parameters');
const {executionPlan}=require('./graph');
function explain(e){
  const http=e.response?.status;
  const raw=String(e.response?.data?.error?.message||'');
  if(/invalid model|model.*not found|unknown model/i.test(raw))return '模型 ID 不可用，请获取模型列表并核对当前账号权限';
  if(http)return 'HTTP '+http+' · '+({400:'请求参数或模型 ID 不被接受',401:'API Key 无效或已过期',402:'余额不足',403:'账号无权限',404:'服务路径或模型不存在',429:'请求受限，请检查额度与并发'}[http]||'网关请求失败');
  if(['ETIMEDOUT','ECONNABORTED'].includes(e.code))return '请求超时，请检查网络或调高超时时间';
  if(e.code==='LLM_OUTPUT_LIMIT')return e.message;
  if(e.code==='LLM_EMPTY'||/返回有效文本/.test(e.message))return '模型未返回有效正文，请检查推理和输出额度';
  return '无法连接或响应格式不正确，请检查地址、协议及网络';
}
async function probe(body){
  const {source:raw,action,model,capability}=body||{};
  const old=ai.getModelSources().find(s=>s.id===raw?.id);
  const key=String(raw?.apiKey||'').trim();
  if(!['connect','list','model'].includes(action)||!Object.values(providers.PROTOCOLS).includes(raw?.protocol))return {error:'请选择有效操作和协议'};
  const source=providers.normalizeSource({id:raw.id,name:raw.name,protocol:raw.protocol,baseUrl:raw.baseUrl,apiKey:key,models:[]});
  if(!raw.baseUrl?.trim())return {error:'请填写模型服务地址'};
  if(!/^https?:\/\//i.test(source.baseUrl))return {error:'请填写 HTTP 或 HTTPS 服务地址'};
  if(!key||key==='__SET__'){
    if(!old||source.baseUrl!==old.baseUrl||source.protocol!==old.protocol)return {error:'新建或更换服务地址、协议后，请重新填写 API Key'};
    source.apiKey=providers.getResolvedApiKey(old);
  }
  if(old&&old.baseUrl===source.baseUrl)source.advanced=old.advanced;
  if(!providers.getResolvedApiKey(source))return {error:'请填写 API Key'};
  const start=Date.now();
  let usage;
  const result={testedAt:new Date().toISOString()};
  try{
    if(action==='list'){
      result.models=(await providers.discoverModels(source)).filter(m=>typeof m.id==='string'&&m.id.length<=200);
      result.message='获取到 '+result.models.length+' 个模型';
    }else if(action==='connect'){
      await providers.testConnection(source);
      result.message='模型列表接口连接成功';
    }else{
      if(!model?.id?.trim()||!['text','image'].includes(capability))return {error:'请填写模型 ID 并选择测试能力'};
      const {id,limits={}}=providers.normalizeModel(model);
      const options={timeoutMs:(limits.timeout||90)*1000,onUsage:u=>{usage=u;}};
      if(capability==='image')await providers.invokeImage(source,id,'蓝色圆形，纯白背景',options);
      else await providers.invokeText(source,id,'只需回复 OK','OK',{...options,maxTokens:Math.min(2048,limits.output||2048,(limits.context||4096)-256),detectTruncation:true,reasoningMode:limits.reasoning||'normal'});
      result.message=capability==='image'?'图片生成成功':'已返回有效正文';
      result.capability=capability;
    }
    result.success=true;
  }catch(e){result.success=false;result.message=explain(e);}
  const count=v=>Number.isSafeInteger(v)?v:null;
  result.elapsed=Date.now()-start;
  if(usage)result.usage={input:count(usage.prompt_tokens??usage.input_tokens??usage.promptTokenCount),
    output:count(usage.completion_tokens??usage.output_tokens??usage.candidatesTokenCount),
    reasoning:count(usage.completion_tokens_details?.reasoning_tokens??usage.thoughtsTokenCount)};
  return result;
}
function preflight(service,project,options){
  const {graph}=project, warnings=[],fresh=new Set();
  const plan=executionPlan(graph,options.targetNodeId,options.startNodeId);
  for(const id of plan){
    const n=graph.nodes.find(x=>x.id===id);
    if(n.kind!=='script')continue;
    if(options.targetNodeId&&id!==options.targetNodeId&&service.canReuseNode(project,n)&&!graph.edges.some(e=>e.target===id&&fresh.has(e.source)))continue;
    fresh.add(id);
    const {scriptKey:k,parameters:p={}}=n.data;
    const legacy={summary_parts:'summary',article:'article',article2:'article2',image_article:'imageArticle',cover:'cover',image_cover:'cover',timeline:'timeline',clips:'clips',html_article:'htmlArticle'};
    const task=k==='section_images'?(p.engine==='ai'?'cover':'summary'):legacy[k]||require('./cut-stages').tasks[k]||(k==='cut_pick'&&p.mode!=='local'?'smartCut':k==='generate_image'?'cover':
      ['llm','batch_llm','iterate_llm','refine_llm','vlm','html_layout'].includes(k)?(k==='html_layout'?'htmlArticle':'summary'):null);
    if(!task)continue;
    let issue;
    try{
      const m=settingsStore.scopedRun(parameterOverrides(k,p),()=>ai.getTaskModel(p.modelTask||task));
      if(!providers.getResolvedApiKey(m))issue='没有配置 API Key';
      else if(m.lastTest?.success===false&&(!m.lastTest.capability||m.lastTest.capability===(task==='cover'?'image':'text')))issue='上次模型测试失败';
      else if(m.listed===false&&m.lastTest?.success!==true)issue='最近获取的模型列表未包含此 ID，建议单独测试';
      else if(m.limits?.fallback&&!m.models.some(x=>x.id===m.limits.fallback))issue='备用模型已移除';
    }catch{issue='模型未绑定、已移除或能力不匹配';}
    if(issue)warnings.push((n.data.label||k)+' · '+issue);
  }
  return warnings;
}
module.exports={probe,preflight};
