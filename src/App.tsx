// ============================================================================
// C盘清理工具 - 主应用组件
// 单页仪表盘布局，支持浅色/深色/跟随系统主题
// ============================================================================

import { useState, useCallback, useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import { 
  SettingsModal, 
  TitleBar, 
  ToastProvider, 
  WelcomeModal, 
  shouldShowWelcome,
  UpdateModal,
  DebugModal,
  DashboardHeader,
  SplashScreen,
  // Footer,
  BackToTopButton,
  AiAssistant,
  SidebarNav,
} from './components';
import { DashboardProvider, useDashboardActions, FontSizeProvider, SettingsProvider, useSettings } from './contexts';
import { APP_MODULES } from './config/modules';
import { useWindowStatePersistence } from './utils/windowState';
import './App.css';

function PageTransitionAccent({ active, onDone }: { active: boolean; onDone: () => void }) {
  if (!active) return null;

  return (
    <motion.div
      // 只动画一条轻量流光，不让大结果 DOM 参与复杂过渡，兼顾质感和性能。
      className="pointer-events-none absolute inset-x-3 top-0 z-20 h-1 overflow-hidden rounded-full"
      initial={{ opacity: 0 }}
      animate={{ opacity: [0, 1, 0.85, 0] }}
      transition={{ duration: 0.56, ease: 'easeOut' }}
      /* 流光播完通知上层清掉 transitionModuleId（原先靠页面入场动画的 onAnimationEnd
         顺带清，但那条动画已停用，见 motion.css 的说明）。 */
      onAnimationComplete={onDone}
    >
      <motion.div
        className="h-full w-2/3 rounded-full bg-gradient-to-r from-transparent via-[var(--brand-green)] to-transparent shadow-[0_0_18px_rgba(7,193,96,0.65)]"
        initial={{ x: '-130%' }}
        animate={{ x: '170%' }}
        transition={{ duration: 0.56, ease: [0.22, 1, 0.36, 1] }}
      />
    </motion.div>
  );
}

// ============================================================================
// 仪表盘内容组件
// ============================================================================

function DashboardContent() {
  const { triggerOneClickScan } = useDashboardActions();
  const { settings } = useSettings();

  // 设置弹窗状态
  const [showSettings, setShowSettings] = useState(false);
  // 欢迎弹窗状态
  const [showWelcome, setShowWelcome] = useState(() => shouldShowWelcome());
  // 隐藏 Debug 弹窗：标题栏 logo 连点三下才打开，生产包同样保留
  const [isDebugOpen, setIsDebugOpen] = useState(false);
  // 模块实例常驻挂载，切换菜单只改可见性，扫描结果和本地状态才能保留。
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [visibleModuleId, setVisibleModuleId] = useState(settings.activeModuleId);
  /* 切页时短暂记住"正在播入场动画"的模块；动画结束清成 null。
     显式写 string | null：默认值来自模块 id 联合类型，不清类型的话
     onAnimationEnd 里没法赋 null（曾因此编译失败）。 */
  const [transitionModuleId, setTransitionModuleId] = useState<string | null>(settings.activeModuleId);
  const visibleModuleIdRef = useRef(settings.activeModuleId);

  // 一键扫描：通过触发器并发启动所有模块扫描
  const handleOneClickScan = useCallback(() => {
    triggerOneClickScan();
  }, [triggerOneClickScan]);

  useEffect(() => {
    const previousModuleId = visibleModuleIdRef.current;
    if (settings.activeModuleId === previousModuleId) return;

    // 只让新页面做轻量入场动画，旧页面立即隐藏。
    // 大目录/全盘分析这类结果 DOM 很重，如果旧页面也参与离场动画，会触发大面积合成和掉帧。
    // 切换前先回到顶部，防止从长页面切到短页面时继承旧 scrollTop，出现大段空白和多余滚动条。
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'auto' });
    visibleModuleIdRef.current = settings.activeModuleId;
    setTransitionModuleId(settings.activeModuleId);
    setVisibleModuleId(settings.activeModuleId);
  }, [settings.activeModuleId]);

  return (
    <div
      data-layout-mode="sidebar"
      data-wallpaper-surface
      className="h-screen flex flex-col bg-[var(--bg-base)] overflow-hidden select-none"
    >
      {/* 顶栏整体：TitleBar + DashboardHeader 是两个组件，但视觉上必须是一整片玻璃。
          玻璃态下把 backdrop-filter 和底色挂在这一层，两个子组件各自不再采样背景 ——
          否则两块各自采样会在交界处出现 1px 色差线（Evan 反复反馈"中间很别扭"）。
          shrink-0：两块高度固定，flex 布局下不能被压缩。 */}
      <div className="glass-header-shell shrink-0">
        <TitleBar
          onSettingsClick={() => setShowSettings(true)}
          onDebugClick={() => setIsDebugOpen(true)}
        />

        {/* 顶部统计栏 */}
        <DashboardHeader
          onOneClickScan={handleOneClickScan}
          onShowWelcome={() => setShowWelcome(true)}
          hideOneClickScan
        />
      </div>

      {/* 设置弹窗 */}
      <SettingsModal isOpen={showSettings} onClose={() => setShowSettings(false)} />

      {/* 欢迎弹窗 */}
      <WelcomeModal isOpen={showWelcome} onClose={() => setShowWelcome(false)} />

      {/* 自动更新检查弹窗 */}
      <UpdateModal autoCheck={true} />

      {/* 隐藏 Debug 弹窗：平时不显示，标题栏 logo 连点三下唤出 */}
      <DebugModal isOpen={isDebugOpen} onClose={() => setIsDebugOpen(false)} />

      <BackToTopButton scrollContainerRef={scrollContainerRef} />
      {/* AI 助手：横向新增的独立浮层，不参与任何模块逻辑。
          传入当前模块 id，让助手知道用户正停留在哪个模块。
          入口可在「设置 → AI 助手」里关掉，关掉只隐藏界面，服务商与密钥都保留。 */}
      {settings.aiAssistantEnabled && <AiAssistant activeModuleId={visibleModuleId} />}

      {/* 主内容区 - 模块实例仍常驻，但 inactive 模块会自行跳过重结果 DOM。 */}
      <main data-wallpaper-surface className="flex-1 min-h-0 overflow-hidden bg-[var(--bg-base)] sidebar-layout">
        <SidebarNav />
        <div className="h-full min-h-0 min-w-0 flex flex-1 flex-col">
          <div ref={scrollContainerRef} className="flex-1 min-h-0 overflow-auto">
            {/* 单页这一层必须自己是 flex 容器：卡片靠 flex-1 铺满可用高度，
                父级不是 flex 的话卡片高度只能由内容决定 —— 各模块头部行数不同，
                底部落点就会各不相同（Evan 反馈"有的太高有的又太低"）。
                min-h-full 保证短内容时至少占满滚动区，长内容仍由外层滚动承载。 */}
            <div className="min-h-full box-border flex flex-col relative p-6 dashboard-container module-stage">
              {APP_MODULES.map((moduleConfig) => {
                const ModuleComponent = moduleConfig.component;
                const isActivePage = visibleModuleId === moduleConfig.id;
                return (
                  <div
                    key={moduleConfig.id}
                    data-module-id={moduleConfig.id}
                    className={
                      isActivePage
                        // flex-1 + flex-col：把"铺满剩下的高度"继续往下传，
                        // 卡片才能吃满；min-height: auto 保证长结果不被压缩。
                        ? 'relative z-10 overflow-visible flex flex-1 flex-col'
                        : 'hidden'
                    }
                    style={isActivePage ? { contentVisibility: 'auto' } : undefined}
                  >
                    <PageTransitionAccent
                      active={isActivePage && transitionModuleId === moduleConfig.id}
                      onDone={() => setTransitionModuleId(null)}
                    />
                    <ModuleComponent isPageActive={isActivePage} />
                  </div>
                );
              })}
            </div>
          </div>

          {/* Footer 不放进滚动区，短页面不会因为版权区参与滚动而出现额外空白。 */}
          {/* <Footer /> */}
        </div>
      </main>

    </div>
  );
}

// ============================================================================
// 主应用组件
// ============================================================================

function App() {
  const [showSplash, setShowSplash] = useState(true);
  const handleSplashComplete = useCallback(() => setShowSplash(false), []);

  // 在启动屏期间恢复窗口尺寸，避免主界面出现后才突然改变布局。
  useWindowStatePersistence();

  // 启动屏和主界面共用同一个 WebView，避免双窗口初始化和窗口切换开销。
  if (showSplash) {
    return <SplashScreen onComplete={handleSplashComplete} />;
  }

  // 主窗口
  return (
    <FontSizeProvider>
      <SettingsProvider>
        <ToastProvider>
          <DashboardProvider>
            <DashboardContent />
          </DashboardProvider>
        </ToastProvider>
      </SettingsProvider>
    </FontSizeProvider>
  );
}

export default App;
