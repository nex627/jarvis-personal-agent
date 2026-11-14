import { tenantBrandName } from '@/config/tenant';
import { useState } from 'react';
import { Heart, Bug, ShieldCheck } from 'lucide-react';
import { BugReportDialog } from '@/components/common/BugReportDialog';
import { Button } from '@/components/ui/button';

/**
 * 关于面板：只展示自有品牌信息（品牌名 / 版本 / 许可证）与本地功能入口。
 * 刻意不出现任何上游仓库地址、上游项目名或作者信息，避免品牌泄漏。
 */
export function AboutSection() {
  const [showBugReport, setShowBugReport] = useState(false);

  return (
    <div className="space-y-6">
      {/* 产品信息 */}
      <div>
        <h2 className="text-lg font-semibold text-foreground mb-1">
          {tenantBrandName()}
        </h2>
        <p className="text-sm text-muted-foreground">
          面向外贸经营的 AI 工作台
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          版本 1.0.0 · MIT License
        </p>
      </div>

      {/* 报告问题 */}
      <div className="space-y-3">
        <div className="flex items-center gap-3">
          <Bug className="w-4 h-4 text-muted-foreground shrink-0" />
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowBugReport(true)}
          >
            <Bug className="w-3.5 h-3.5" />
            报告问题
          </Button>
        </div>
        <div className="flex items-center gap-3">
          <ShieldCheck className="w-4 h-4 text-muted-foreground shrink-0" />
          <span className="text-sm text-muted-foreground">
            数据保存在你自己的部署环境中
          </span>
        </div>
      </div>

      <BugReportDialog
        open={showBugReport}
        onClose={() => setShowBugReport(false)}
      />

      <hr className="border-border" />

      {/* 设计哲学 */}
      <div>
        <div className="flex items-center gap-2 mb-3">
          <Heart className="w-4 h-4 text-rose-500" />
          <h3 className="text-sm font-medium text-foreground">设计哲学</h3>
        </div>
        <p className="text-sm text-muted-foreground leading-relaxed">
          复用成熟的 Claude Agent
          SDK，把产品重心放在工作区、渠道连接、能力治理和多用户协作体验上。
        </p>
      </div>
    </div>
  );
}
