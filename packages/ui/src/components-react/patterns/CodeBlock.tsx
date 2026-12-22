import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Check, Copy, X } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { escapeHtml } from '../../lib/text.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';

function CopyAction({ label }: { label: string }): React.ReactElement {
  return (
    <Button type="button" variant="ghost" size="icon-sm" className="md-codeblock__copy"
      data-md-copy="true" title={label} aria-label={label}>
      <Copy size={16} aria-hidden="true" />
      <Check size={16} aria-hidden="true" className="text-success" />
      <X size={16} aria-hidden="true" className="text-destructive" />
    </Button>
  );
}

// marked 及流式直写共用同一份静态外壳，避免每个 token 都重新渲染图标。
// body 只接收已转义文本或高亮器生成的 HTML，结果仍经过 Markdown 的 DOMPurify。
// 在模块初始化时生成按钮，避免在 MarkdownBlock 的 React SSR 中嵌套静态渲染。
const copyAction = renderToStaticMarkup(<CopyAction label="__COPY_LABEL__" />);
const scrollControl = renderToStaticMarkup(
  <Input type="range" variant="ghost" className="md-codeblock__scroll h-5 p-0" hidden
    min={0} defaultValue={0} aria-label="__SCROLL_LABEL__" />,
);

export function renderCodeBlockHtml(language: string, body: string): string {
  const action = copyAction.replaceAll('__COPY_LABEL__', escapeHtml(t('common.copy')));
  const scroll = scrollControl.replace('__SCROLL_LABEL__', escapeHtml(t('common.scrollCode')));
  const lang = escapeHtml(language);
  return `<flux-code-block class="md-codeblock code-block-wrapper" data-lang="${lang}">${action}<pre class="md-pre"><code class="language-${lang}">${body}</code></pre>${scroll}</flux-code-block>`;
}

// 直写 innerHTML 不会触发 React effect。生命周期跟随代码块，删除、换页时释放观察器。
if (typeof customElements !== 'undefined' && !customElements.get('flux-code-block')) {
  customElements.define('flux-code-block', class extends HTMLElement {
    private cleanup?: () => void;

    connectedCallback(): void {
      const pre = this.querySelector<HTMLElement>(':scope > pre.md-pre');
      const bar = this.querySelector<HTMLInputElement>(':scope > input.md-codeblock__scroll[type="range"]');
      if (!pre || !bar || !pre.firstElementChild) return;

      const sync = () => {
        const left = pre.scrollLeft;
        bar.value = String(left);
        pre.classList.toggle('has-left', left > 0);
        pre.classList.toggle('has-right', left < Number(bar.max) - 0.5);
      };
      const scroll = () => { pre.scrollLeft = bar.valueAsNumber; };
      const observer = new ResizeObserver(() => {
        const width = pre.clientWidth;
        const total = pre.scrollWidth;
        const overflow = width > 0 && total > width;
        bar.hidden = !overflow;
        if (!overflow) {
          delete this.dataset.gestureIgnore;
          return;
        }
        this.dataset.gestureIgnore = 'pan-x';
        bar.max = String(total - width);
        bar.style.setProperty('--thumb-width', `${100 * width / total}%`);
        sync();
      });
      observer.observe(pre);
      observer.observe(pre.firstElementChild);
      bar.addEventListener('input', scroll);
      pre.addEventListener('scroll', sync, { passive: true });
      this.cleanup = () => {
        observer.disconnect();
        bar.removeEventListener('input', scroll);
        pre.removeEventListener('scroll', sync);
      };
    }

    disconnectedCallback(): void {
      this.cleanup?.();
    }
  });
}
