import type { TerminalTarget } from '../types.ts';

const POPUP_TEMPLATES: Readonly<Record<Exclude<TerminalTarget, 'all'>, string>> = {
  tmux: [
    '# tmux (~/.tmux.conf): open kimi-hud inspector popup with Prefix + k',
    'bind-key k display-popup -E -w 85% -h 75% -d "#{pane_current_path}" "kimi-hud -p"',
  ].join('\n'),
  kitty: [
    '# Kitty (~/.config/kitty/kitty.conf): open kimi-hud overlay with Ctrl+Shift+K',
    'map ctrl+shift+k launch --type=overlay --cwd=current kimi-hud -p',
  ].join('\n'),
  wezterm: [
    '# WezTerm (~/.wezterm.lua): bind Ctrl+Shift+K to split inspector overlay',
    'keys = {',
    '  { key = "K", mods = "CTRL|SHIFT", action = wezterm.action.SplitPane {',
    '      direction = "Down", size = { Percent = 40 }, command = { args = { "kimi-hud", "-p" } },',
    '  } },',
    '}',
  ].join('\n'),
  ghostty: [
    '# Ghostty (~/.config/ghostty/config): open quick split or run !kimi-hud -p inside Kimi Code',
    'keybind = ctrl+shift+k=new_split:down',
  ].join('\n'),
  iterm2: ['# iTerm2: Profiles -> Keys -> Key Bindings -> Send Text / Run Coprocess', '# Command: kimi-hud -p'].join(
    '\n',
  ),
};

const WATCH_PANE_TEMPLATES: Readonly<Record<'tmux' | 'wezterm' | 'kitty' | 'ghostty', string>> = {
  tmux: [
    '# tmux: open a 36-column live watch pane beside Kimi Code',
    'tmux split-window -h -l 36 -c "#{pane_current_path}" "kimi-hud watch --preset compact"',
  ].join('\n'),
  wezterm: [
    '# WezTerm: open right split running live kimi-hud watch',
    'wezterm cli split-pane --right --percent 30 -- kimi-hud watch --preset compact',
  ].join('\n'),
  kitty: [
    '# Kitty: launch vertical split running live kimi-hud watch',
    'kitty @ launch --location=vsplit --cwd=current kimi-hud watch --preset compact',
  ].join('\n'),
  ghostty: ['# Ghostty: open a split (Cmd+D / Ctrl+Shift+O) and run:', 'kimi-hud watch --preset compact'].join('\n'),
};

export function formatKeybindingTemplates(target: TerminalTarget = 'all'): string {
  if (target !== 'all') {
    return `${POPUP_TEMPLATES[target]}\n`;
  }
  return `${Object.values(POPUP_TEMPLATES).join('\n\n')}\n`;
}

export function formatWatchPaneTemplates(target: 'tmux' | 'wezterm' | 'kitty' | 'ghostty' | 'all' = 'all'): string {
  if (target !== 'all') {
    return `${WATCH_PANE_TEMPLATES[target]}\n`;
  }
  return `${Object.values(WATCH_PANE_TEMPLATES).join('\n\n')}\n`;
}
