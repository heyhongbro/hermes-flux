import React, { useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, Orbit, Layers, Sun, Moon, Monitor, Smartphone, Server, MessageSquare, Cpu, Box } from 'lucide-react';
import { FLUX_THEMES, fluxMetrics } from '../../packages/ui/src/tokens/flux.js';
import { setLocale } from '../../packages/ui/src/i18n/index.js';
import { Button } from '../../packages/ui/src/components-react/primitives/Button.js';
import { Badge } from '../../packages/ui/src/components-react/primitives/Badge.js';
import { Switch } from '../../packages/ui/src/components-react/primitives/Switch.js';
import { Input } from '../../packages/ui/src/components-react/primitives/Input.js';
import { Select } from '../../packages/ui/src/components-react/primitives/Select.js';
import { Surface } from '../../packages/ui/src/components-react/primitives/Surface.js';
import { ListRow } from '../../packages/ui/src/components-react/primitives/ListRow.js';
import { EmptyState } from '../../packages/ui/src/components-react/patterns/EmptyState.js';
import { FilterTabs } from '../../packages/ui/src/components-react/patterns/FilterTabs.js';
import { SegmentedControl } from '../../packages/ui/src/components-react/patterns/SegmentedControl.js';
import { GatewayScopeGuard, GatewaySwitcher } from '../../packages/ui/src/components-react/patterns/GatewaySwitcher.js';
import { CapabilityNotice } from '../../packages/ui/src/components-react/patterns/CapabilityNotice.js';
import { ConversationTrace } from '../../packages/ui/src/components-react/conversation/ConversationTrace.js';

setLocale('zh');
const small = matchMedia('(max-width: 700px)');
const tabs = [['gateway','多网关'],['trace','对话过程'],['kit','基础组件']].map(([id,label])=>({id,label,testId:id+'-tab'}));
const gateways = [
  ['lab','Lab','connected'],['work','Work','connected'],['studio','Studio','offline'],
  ['dev','Dev','connecting'],['edge','Edge','auth_error'],['home','Home','disabled'],
].map(([id,name,status])=>({id,name,status,enabled:status!=='disabled',url:''}));
const resources = [
  {id:'hermes',gatewayId:'lab',label:'Hermes Preview',icon:<Orbit/>},
  {id:'hermes',gatewayId:'work',label:'Hermes Preview',icon:<Orbit/>},
  {id:'architect',gatewayId:'work',label:'架构师 · Architect',icon:<Layers/>},
];
const Density = React.createContext('desktop');
function Action({children,action,id,variant='outline',label,disabled}){
  return <Button density={React.useContext(Density)} variant={variant} size={label?'icon-sm':'action'}
    title={label} aria-label={label} data-testid={id} onClick={action} disabled={disabled}>{children}</Button>;
}
function Panel({title,name,hint,children,foot,id}) {
  return <Surface data-testid={id} level="card" specular={false} padding="none" className="example">
    <div className="heading"><h2>{title}</h2><code>{name}</code></div>
    <p className="hint">{hint}</p><div className="example-body">{children}</div>
    {foot && <div className="foot">{foot}</div>}
  </Surface>;
}
function Target({gateway,id}){
  return <div className="target"><Server/><span>{gateway.name}</span><span className="ok">已连接</span>
    <code data-testid={id}>{gateway.id}</code></div>;
}
function GatewayPage(){
  const density=React.useContext(Density);
  const [current,open]=useState(resources[0]);
  const [pair,choose]=useState('lab');
  const [menu,pick]=useState('lab');
  const [lost,setLost]=useState(false);
  const byId=new Map(gateways.map(g=>[g.id,g]));
  const selectedMenu=byId.get(menu);
  const selectedPair=byId.get(pair);
  const boundGateway=byId.get(current.gatewayId);
  return <div className="examples" data-testid="gateway-demo">
    <Panel title="全部智能体" name="ListRow · 多源汇总" id="aggregate" hint="跨网关平铺。点击同名 BOT，查看实际打开的资源。"
      foot={<>当前资源 <code data-testid="resource-key">{current.gatewayId} / {current.id}</code></>}>
      <div>
        {resources.map(row=>{
          const gw=byId.get(row.gatewayId);
          return <ListRow key={row.gatewayId+'/'+row.id} leading={row.icon}
            trailing={<span className="flex items-center gap-1 text-aux text-muted-foreground"><Server size={14} aria-hidden="true"/>{gw?.name}</span>}
            disabled={gw?.status!=='connected'} onClick={()=>open(row)}>{row.label}</ListRow>;
        })}
      </div>
    </Panel>
    <Panel title="模型与提供方" name="GatewaySwitcher + GatewayScopeGuard" hint="明确选择管理目标。切到 Studio 可查看离线拦截。"
      foot={<><span>已保存 · {gateways.length} 个网关</span><Action id="stale" variant="ghost" action={()=>{pick(lost?'lab':'missing');setLost(!lost)}}>{lost?'恢复选择':'模拟失效'}</Action></>}>
      <GatewaySwitcher gateways={gateways} selectedGatewayId={selectedMenu?.id} density={density} strictSelection
        variant="toolbar" onSelectGateway={id=>{pick(id);setLost(false)}} data-testid="scope-menu"/>
      {selectedMenu ? (
        <GatewayScopeGuard gateways={gateways} selectedGatewayId={selectedMenu.id} includeSingle density={density}
          onOpenGatewaySettings={()=>{}}>
          <Target gateway={selectedMenu} id="menu-target"/>
          <div className="record"><Box/>{selectedMenu.id==='lab'?'OpenAI  ·  3 个模型':'Anthropic  ·  2 个模型'}</div>
        </GatewayScopeGuard>
      ) : <EmptyState size="compact" title="请选择网关"/>}
    </Panel>
    <Panel title="定时任务" name="GatewaySwitcher · segments" hint="两个常用网关快速切换，只更新当前面板。">
      <GatewaySwitcher gateways={gateways.slice(0,2)} selectedGatewayId={pair} density={density} strictSelection
        variant="segments" onSelectGateway={choose}/>
      {selectedPair ? (
        <GatewayScopeGuard gateways={gateways.slice(0,2)} selectedGatewayId={selectedPair.id} includeSingle density={density}
          onOpenGatewaySettings={()=>{}}>
          <Target gateway={selectedPair} id="pair-target"/>
          <div className="record"><Activity/>{selectedPair.id==='lab'?'工作区质量检查':'项目日报'}<code>{selectedPair.id==='lab'?'09:00':'18:00'}</code></div>
        </GatewayScopeGuard>
      ) : null}
    </Panel>
    <Panel title="当前会话" name="GatewayScopeGuard · bound" hint="跟随会话绑定的网关。其他面板的切换不会改变这里。">
      <span className="flex items-center gap-1 text-aux text-muted-foreground"><Server size={14} aria-hidden="true"/>{boundGateway?.name}</span>
      {boundGateway ? (
        <GatewayScopeGuard gateways={gateways} selectedGatewayId={boundGateway.id} includeSingle density={density}
          onOpenGatewaySettings={()=>{}}>
          <div className="record"><MessageSquare/>{current.label}</div>
          <div className="record"><Cpu/>{boundGateway.id==='lab'?'GPT-4o Mini':'Sonnet 4.5'}</div>
        </GatewayScopeGuard>
      ) : null}
    </Panel>
    <Panel title="能力不可用提示" name="CapabilityNotice · 4 态归因" id="capability-notice-demo" hint="入口照常展示，触发不支持能力时就地明确区分版本过低、后端禁用、Relay 拦截与未核验。">
      <div className="flex flex-col gap-2">
        <CapabilityNotice
          density={density}
          testId="gallery-capability-low-version"
          feedback={{
            capabilityId: 'fileVersionRollback',
            gatewayId: 'lab',
            reason: 'low-gateway-version',
            currentVersion: '0.22.5',
            minRequiredVersion: '1.1.2',
            upgradeHint: 'hermes update',
            titleKey: 'capability.lowVersionTitle',
            bodyKey: 'capability.lowVersionBody',
            actionKind: 'upgrade-guide',
            preserveDrafts: true,
            message: '',
          }}
        />
        <CapabilityNotice
          density={density}
          testId="gallery-capability-backend-disabled"
          feedback={{
            capabilityId: 'fsRename',
            gatewayId: 'work',
            reason: 'backend-disabled',
            currentVersion: '1.1.2',
            minRequiredVersion: '1.0.7',
            upgradeHint: null,
            titleKey: 'capability.backendDisabledTitle',
            bodyKey: 'capability.fsRenameDeniedBody',
            actionKind: 'none',
            preserveDrafts: true,
            message: '',
          }}
        />
        <CapabilityNotice
          density={density}
          testId="gallery-capability-relay-blocked"
          feedback={{
            capabilityId: 'nativePkce',
            gatewayId: 'edge',
            reason: 'relay-blocked',
            currentVersion: '1.1.2',
            minRequiredVersion: '1.1.0',
            upgradeHint: null,
            titleKey: 'capability.relayBlockedTitle',
            bodyKey: 'capability.relayBlockedBody',
            actionKind: 'switch-direct',
            preserveDrafts: true,
            message: '',
          }}
          onAction={() => {}}
        />
        <CapabilityNotice
          density={density}
          testId="gallery-capability-auth-unknown"
          feedback={{
            capabilityId: 'fsRename',
            gatewayId: 'dev',
            reason: 'auth-or-unknown',
            currentVersion: null,
            minRequiredVersion: '1.0.7',
            upgradeHint: null,
            titleKey: 'capability.authUnknownTitle',
            bodyKey: 'capability.authUnknownBody',
            actionKind: 'reauthenticate',
            preserveDrafts: true,
            message: '',
          }}
          onAction={() => {}}
        />
      </div>
    </Panel>
  </div>;
}

const read = {id:'read',name:'read_file',args:'packages/ui/src/tokens/skins.ts',durationMs:132,status:'completed',
  output:'export const SKINS: Record<string, SkinDefinition> = { … }'};
const find = {id:'search',name:'search_files',args:'GatewaySwitcher',status:'completed',durationMs:486,
  output:'packages/ui/src/components-react/patterns/GatewaySwitcher.tsx'};
const command = {id:'test',name:'terminal',args:'npm run build:ui',status:'running'};
function TracePage(){
  const density=React.useContext(Density);
  const [stage,change]=useState('mixed');
  const [turn,next]=useState(1);
  const [source,bind]=useState('Lab');
  const [session,move]=useState(1);
  const [step,advance]=useState(1);
  const [reverse,flip]=useState(false);
  const names={mixed:'混合状态',single:'单次调用',more:'流式追加',done:'全部完成'};
  const list=stage==='single'?[read]:[read,find,stage==='done'?{...command,status:'completed',durationMs:1800,output:'Build complete'}:command];
  if(stage==='mixed')list.push({id:'check',name:'terminal',status:'failed',args:'npm run typecheck',durationMs:2410,
    output:JSON.stringify({exit_code:1,output:'TS2322 · Type mismatch in preview fixture'})});
  const steps=[{id:String(step),thought:'核对网关选择器的使用范围。\n检查设置、自动化和会话列表，区分资源汇总与明确选择目标的场景。',thoughtDurationMs:3200,tools:reverse?list.reverse():list}];
  if(stage==='mixed')steps.push({id:'b',thought:'正在检查失败的类型声明…',thinking:true,tools:[]});
  const set=v=>{change(v);flip(false)};
  return <div className="trace-demo">
    <Surface level="card" padding="none" specular={false} className="example">
      <div className="heading"><h2>工作区架构与质量门禁分析</h2><code>{source} / {session}</code></div>
      <div className="chatline">检查网关组件的复用情况，跑一遍构建。</div>
      <div className="botline"><span className="face"><Orbit/></span><b>Hermes Preview</b><small>第 {turn} 轮 · 步骤 {step}</small></div>
      <p className="message">我会先检查主题和组件引用，再验证 UI 包能否构建。</p>
      <ConversationTrace gatewayId={source} sessionId={String(session)} turnId={String(turn)} steps={steps} density={density}/>
      <p className="message">{stage==='done'?'UI 包构建成功，找到了共用的网关选择器。':stage==='mixed'?'类型检查出现错误，构建仍在运行。':'已读取主题定义。'}</p>
      <div className="foot">本地演示数据 <code>{names[stage]}</code></div>
    </Surface>
    <div className="side-tools"><h2>状态预览</h2>
      <p className="hint">先展开一条调用，再追加或调整顺序，检查展开状态。</p>
      <div className="actions">
        <Action id="first-step" action={()=>set('single')}>单次调用</Action>
        <Action id="append" action={()=>set('more')}>追加调用</Action>
        <Action id="reorder" action={()=>flip(!reverse)} disabled={list.length===1}>调换顺序</Action>
        <Action action={()=>set('done')}>全部完成</Action>
        <Action action={()=>set('mixed')}>混合状态</Action>
        <Action id="new-step" action={()=>advance(step+1)}>新步骤</Action>
        <Action id="new-session" action={()=>move(session+1)}>新会话</Action>
        <Action id="new-source" action={()=>bind(source==='Lab'?'Work':'Lab')}>另一网关的会话</Action>
        <Action id="new-turn" action={()=>next(turn+1)}>新一轮</Action>
      </div>
      <div className="parts">{['ConversationTrace','ThoughtBlock','ToolCallGroup','StreamRow','ToolOutput'].map(k=><code key={k}>{k}</code>)}</div>
    </div>
  </div>;
}

function Kit(){
  const density=React.useContext(Density);
  const [check,toggle]=useState(true),[query,set]=useState(''),[font,choose]=useState('Inter'),[index,select]=useState(0);
  const hits=resources.filter(x=>x.label.toLowerCase().includes(query.trim().toLowerCase()));
  const reset=()=>{toggle(true);set('');choose('Inter');select(0)};
  return <div className="examples">
    <Panel title="操作与状态" name="Button · Badge" hint="主操作、次操作、危险操作和禁用。">
      <div className="actions" data-testid="button-variants">
        <Action variant="default" action={()=>toggle(true)}>开启</Action>
        <Action variant="outline" action={reset}>重置</Action>
        <Action variant="secondary" action={()=>set('Lab')}>填入示例</Action>
        <Action variant="ghost" action={()=>set('')}>取消</Action>
        <Action variant="link" action={()=>set('Studio')}>查找 Studio</Action>
        <Action variant="destructive" action={()=>toggle(false)}>停用</Action>
        <Action variant="ghost-destructive" action={()=>set('')}>清除</Action>
        <Action disabled>不可用</Action>
      </div>
      <div className="record"><Badge>{check?'已启用':'已停用'}</Badge><Badge variant="outline">只读</Badge><Badge variant="destructive">失败</Badge></div>
    </Panel>
    <Panel title="偏好设置" name="Switch · Select" hint="双端共享字段与选中状态。">
      <div className="field">显示列表副标题<Switch density={density} checked={check} onCheckedChange={toggle} aria-label="显示列表副标题"/></div>
      <div className="field">界面字体<div className="picker"><Select density={density} ariaLabel="界面字体" value={font} onChange={choose}
        groups={[{label:'',options:['Inter','Geist','System'].map(label=>({value:label,label}))}]}/></div></div>
    </Panel>
    <Panel title="搜索与选择" name="Input · ListRow" hint="尝试无匹配关键词或切换列表选中项。">
      <Input density={density} placeholder="搜索智能体" aria-label="搜索智能体" value={query} onChange={e=>set(e.target.value)}/>
      <div className="result">{hits.length?hits.map(x=><ListRow key={x.gatewayId+x.id} leading={x.icon} trailing={check?x.gatewayId:null}
        selected={index===resources.indexOf(x)} onClick={()=>select(resources.indexOf(x))}>{x.label}</ListRow>):<EmptyState title="未找到智能体" actions={<Action action={()=>set('')}>清空搜索</Action>}/>}</div>
    </Panel>
    <Panel title="语义色与尺寸" name="Tokens" hint="同一组角色随明暗和平台密度切换。">
      <div className="tokens">{['background','card','popover','foreground','info','success','warning','destructive'].map(key=>
        <div key={key}><i style={{background:'var(--'+key+')'}}/><code>{key}</code></div>)}</div>
      <div className="foot">4 px 网格 <code>{density==='mobile'?'44 px · 触控':'32 px · 标准控件'}</code></div>
    </Panel>
  </div>;
}

function Gallery(){
  const [tab,show]=useState('gateway'),[dark,theme]=useState(true),[mobile,size]=useState(small.matches);
  React.useEffect(()=>{
    const match = event=>size(event.matches);
    small.addEventListener('change',match);
    return ()=>small.removeEventListener('change',match);
  },[]);
  const density=mobile?'mobile':'desktop';
  useLayoutEffect(()=>{
    const root=document.documentElement;
    root.style.colorScheme=dark?'dark':'light';
    for(const [key,value] of Object.entries({...FLUX_THEMES[dark?'dark':'light'],...fluxMetrics(density)})){
      if(key.startsWith('--')) root.style.setProperty(key,value);
    }
    root.dataset.density=density;
  },[dark,density]);
  return <Density.Provider value={density}>
    <header><div className="brand"/><b>Hermes Flux</b><span className="version">Design System 2.0</span>
      <div className="spacer"/>
      <div className="density"><SegmentedControl ariaLabel="显示密度" value={density} onChange={v=>size(v==='mobile')}
        options={[{value:'desktop',icon:<Monitor/>,label:'桌面'},{value:'mobile',icon:<Smartphone/>,label:'移动'}]}/></div>
      <Action variant="ghost" id="theme" label={dark?'浅色主题':'深色主题'} action={()=>theme(!dark)}>{dark?<Sun/>:<Moon/>}</Action>
    </header>
    <main data-flux-island>
      <div className="tabsbar"><FilterTabs value={tab} options={tabs} onChange={show} ariaLabel="组件预览" density={density} align={mobile?'equal':'start'}/></div>
      <div className="sectionline"><h1>{tab==='gateway'?'网关与资源范围':tab==='trace'?'思考与工具调用':'控件与设计令牌'}</h1>
        <span>{mobile?'移动端':'桌面端'} · {dark?'深色':'浅色'}</span></div>
      {tab==='gateway'?<GatewayPage/>:tab==='trace'?<TracePage/>:<Kit/>}
    </main>
  </Density.Provider>;
}
createRoot(document.getElementById('root')).render(<Gallery/>);
