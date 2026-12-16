const fs = require('fs');
const path = require('path');
const config = require('../../config');
const logger = require('../../utils/logger');
const {throwIfCancelled, isCancellation} = require('../../utils/cancellation');
const {DEFAULT_LLM_PROMPT} = require('./ai-nodes');
const {resolveTextTask} = require('./ai-models');
const {executeParseDocument, readDocument, writeDocument, noLinks} = require('./universal-documents');

async function materialText(asset, workDir, taskId, index) {
  if (!asset || !asset.path) return '';
  if (asset.collection) throw new Error('集合材料请先连接集合遍历或取出集合项');
  const format = String(asset.format || path.extname(asset.path).slice(1)).toLowerCase();
  if (['txt','md','markdown','srt'].includes(format)) {
    if ((await fs.promises.stat(asset.path)).size>2*1024*1024) throw new Error('输入文档超过 2 MB，请先拆分材料');
    return (await readDocument(asset.path, 2*1024*1024)).toString('utf8').replace(/^\uFEFF/,'').trim();
  }
  const parsed = await executeParseDocument({input:asset,workDir:path.join(workDir,`attachment-${index}`),taskId,parameters:{outputFormat:'md'}});
  return (await readDocument(parsed.path,2*1024*1024)).toString('utf8').trim();
}
function boundedMessages(messages, maximum) {
  const result=[];let size=0,truncated=false;
  for (let i=messages.length-1;i>=0;i--) {
    const message=messages[i];
    if (size+message.content.length>maximum) {
      truncated=true;
      if (!result.length) result.unshift({...message,content:message.content.slice(-maximum)});
      break;
    }
    result.unshift(message);size+=message.content.length;
  }
  return {messages:result,truncated};
}
async function contextMessages(asset, parameters) {
  if (!asset) return [];
  const value=JSON.parse((await readDocument(asset.path,2*1024*1024)).toString('utf8'));
  if (!value || typeof value!=='object' || value.version!==1 || value.kind!=='llm-context' || !Array.isArray(value.messages) || value.messages.length>1000
    || value.messages.some(message=>!message || !['user','assistant'].includes(message.role) || typeof message.content!=='string')) throw new Error('会话上下文格式无效，请连接 LLM 的会话输出');
  const history=parameters.contextMode==='full'?value.messages:value.messages.filter(message=>message.role==='assistant').slice(-1);
  return boundedMessages(history,parameters.contextLimit??1000000).messages;
}
async function executeUniversalLlm({input,inputs={},attachments=[],workDir,taskId,parameters={},multimodal=false,invoke}={}) {
  throwIfCancelled(taskId);
  await fs.promises.mkdir(workDir,{recursive:true});
  const modelTask=resolveTextTask(parameters.modelTask||'summary');
  const format=parameters.outputFormat||'md';
  if (!['md','txt'].includes(format)) throw new Error('LLM 输出格式仅支持 Markdown 或 TXT');
  const maximum=parameters.contextLimit??1000000;
  if (!Number.isInteger(maximum)||maximum<1000||maximum>1000000) throw new Error('会话上下文字符限制无效');
  const promptMaterial=inputs.prompt?await materialText(inputs.prompt,workDir,taskId,'prompt'):'';
  const prompt=promptMaterial||parameters.prompt?.trim()||DEFAULT_LLM_PROMPT;
  const primary=inputs.input||input;
  const media=[],pieces=[];
  if (parameters.text?.trim()) pieces.push(parameters.text.trim());
  const addMaterial=async (asset,index,label) => {
    if (['image','audio','video'].includes(asset.type)) {
      if (!multimodal) throw new Error('文本 LLM 不接受媒体文件，请连接多模态理解节点');
      media.push(asset);return;
    }
    const content=await materialText(asset,workDir,taskId,index);
    if (content) pieces.push(`${label}\n${content}`);
  };
  if (primary) await addMaterial(primary,'input','【连接的文档材料】');
  const allAttachments=[...(Array.isArray(inputs.attachments)?inputs.attachments:inputs.attachments?[inputs.attachments]:[]),...attachments];
  const seen=new Set();let index=0;
  for (const asset of allAttachments) {
    const key=asset.id||asset.path;
    if (seen.has(key)) continue;seen.add(key);
    if (++index>10) throw new Error('参考附件最多为10份');
    await addMaterial(asset,index,`【附件 ${index}：${asset.name||'未命名材料'}】`);
  }
  const user=pieces.join('\n\n')||(media.length?'请根据指令分析提供的媒体材料。':'请根据以上指令完成任务。');
  if (!pieces.length&&!media.length&&!parameters.prompt?.trim()&&!promptMaterial) throw new Error('请填写用户输入或提示词，或连接／选择有内容的文档附件');
  if (Buffer.byteLength(user,'utf8')>2*1024*1024) throw new Error('全部文字材料合计超过2 MB，请先拆分后处理');
  const history=await contextMessages(inputs.context,parameters);
  const messages=[{role:'system',content:prompt},...history,{role:'user',content:user}];
  const generate=invoke||require('./universal-model').invokeConversation;
  let result;
  for (let attempt=1;attempt<=Math.max(1,Math.min(5,config.ai.retryCount||3));attempt++) {
    throwIfCancelled(taskId);
    try {result=await generate({modelTask,messages,media,parameters,taskId});break;}
    catch(error) {
      const status=error.response?.status;
      if (isCancellation(error)||attempt>=Math.max(1,Math.min(5,config.ai.retryCount||3))||(status>=400&&status<500&&status!==429)||!error.response&&!error.code) throw error;
      logger.warn(`模型请求失败，准备重试 ${attempt+1}`,taskId);
      const delay=Math.min(30000,config.ai.retryDelay||0);
      for(let elapsed=0;elapsed<delay;elapsed+=100) {throwIfCancelled(taskId);await new Promise(resolve=>setTimeout(resolve,Math.min(100,delay-elapsed)));}
    }
  }
  if (typeof result!=='string'||!result.trim()) throw new Error('模型未返回有效文本');
  throwIfCancelled(taskId);
  const document=await writeDocument(workDir,'output',result,format,taskId);
  const bounded=boundedMessages([...history,{role:'user',content:user},{role:'assistant',content:result}],maximum);
  const contextPath=path.join(workDir,'context.json');
  await fs.promises.writeFile(contextPath,JSON.stringify({version:1,kind:'llm-context',...bounded},null,2));
  return {outputs:[{...document,outputPort:'output'},{path:contextPath,type:'document',format:'json',collection:false,outputPort:'context'}]};
}
async function executeRefineLlm({input,inputs={},attachments=[],workDir,taskId,parameters={},execute=executeUniversalLlm}) {
  const rounds=parameters.maxRounds??3;
  const stopText=(parameters.stopText??'[完成]').trim();
  if (!Number.isInteger(rounds)||rounds<1||rounds>10) throw new Error('迭代轮数必须在1至10之间');
  const items=Array.from({length:rounds},(_,i)=>({index:i+1,label:`第${i+1}轮`,status:'queued'}));
  const report=completed=>logger.progress('多轮迭代',null,taskId,`已完成${completed}/${items.length}轮`,{mode:'stages',stage:'多轮迭代',progressBasis:'batch-items',completed,total:items.length,items:items.map(item=>({...item}))});
  let previous,completed=0;
  for(let i=0;i<rounds;i++) {
    throwIfCancelled(taskId);items[i].status='running';report(completed);
    const iterationInputs=i?{...inputs,input:previous.outputs.find(item=>item.outputPort==='output'),context:previous.outputs.find(item=>item.outputPort==='context')}:inputs;
    try {
      previous=await execute({input:i?iterationInputs.input:input,inputs:iterationInputs,attachments,workDir:path.join(workDir,`round-${String(i+1).padStart(3,'0')}`),taskId,
        parameters:{...parameters,...(i?{text:[parameters.text,parameters.revisionPrompt??'检查上一轮结果，修正遗漏和不准确之处，直接给出改进后的完整正文；已满足要求时添加[完成]。'].filter(Boolean).join('\n\n'),contextMode:'full'}:{})}});
      items[i].status='completed';completed++;report(completed);
      if (stopText) {
        const content=(await readDocument(previous.outputs.find(item=>item.outputPort==='output').path)).toString('utf8');
        if (content.includes(stopText)) {items.splice(i+1);report(completed);break;}
      }
    } catch(error) {items[i].status='failed';report(completed);throw error;}
  }
  return previous;
}
module.exports={executeUniversalLlm,executeRefineLlm,contextMessages,boundedMessages};
