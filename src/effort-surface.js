// Placement only. All route checks, settings writes and controls are shared.
const nativeMenu = '[data-model-menu][role="menu"]'
const sharedMenu = '[data-dsh-reasoning-surface]'
const claudeMenu = '.dsh-claude-effort-popover[data-dsh-claude-model-owner="composer"]'
const claudeTrigger = 'button.dsh-claude-effort-btn[aria-expanded="true"]'
const openTrigger = 'button[aria-expanded="true"][aria-controls]'
const effortRow = 'button[role="menuitemradio"][aria-checked]'
const relevant = [nativeMenu, sharedMenu, claudeMenu, '.dsh-claude-effort-btn'].join(',')

function visible(node) {
  return node?.isConnected && !node.closest('[hidden], [inert], [aria-hidden="true"]') && node.getClientRects().length !== 0
}

export function findEffortSurface(composer) {
  if (!visible(composer)) return null
  const doc = composer.ownerDocument
  const matches = new Map()
  for (const trigger of composer.querySelectorAll(openTrigger)) {
    if (!visible(trigger)) continue
    const menu = doc.getElementById(trigger.getAttribute('aria-controls'))
    if (!visible(menu)) continue
    if (menu.matches(sharedMenu)) {
      const target = menu.querySelector('[data-dsh-reasoning-actions]')
      if (visible(target)) matches.set(target, 'inline')
    } else if (menu.matches(nativeMenu)) {
      // Root and model-picker views must not qualify. The stock effort view
      // alone has direct radio rows without any provider/model payload.
      const list = menu.querySelector(':scope > .scrollable')
      const options = list && [...list.children].filter(node => !node.matches('[data-responses-fast-placement="corner"]'))
      if (options?.length && options.every(row => row.matches(effortRow) && !row.querySelector('[data-model-id]'))) {
        matches.set(list, 'corner')
      }
    }
  }
  // This theme's slider card is owned by the composer but is not linked by
  // aria-controls. Match it only if exactly one open trigger can own it.
  const themeTriggers = [...doc.querySelectorAll(claudeTrigger)].filter(visible)
  if (themeTriggers.length === 1 && composer.contains(themeTriggers[0])) {
    const menus = [...doc.querySelectorAll(`${claudeMenu}[data-open="true"][role="menu"]`)].filter(visible)
    const menu = menus.length === 1 ? menus[0] : null
    if (menu?.querySelector('[role="slider"]')) {
      const target = menu.querySelector('.dsh-claude-effort-head')
      if (visible(target)) matches.set(target, 'inline')
    }
  }
  if (matches.size !== 1) return null
  const [[target, placement]] = matches
  return { target, placement }
}

export function observeEffortSurface(composer, publish) {
  const doc = composer.ownerDocument
  const win = doc.defaultView
  let frame = 0
  let current
  const sync = () => {
    frame = 0
    const next = findEffortSurface(composer)
    if (current?.target === next?.target && current?.placement === next?.placement && current !== undefined) return
    current = next
    publish(next)
  }
  const schedule = () => { if (!frame) frame = win.requestAnimationFrame(sync) }
  const carriesSurface = node => node.nodeType === 1 && (node.matches(relevant) || node.querySelector(relevant))
  const observer = new win.MutationObserver(records => {
    if (records.some(({ target, type, attributeName, addedNodes, removedNodes }) =>
      target.nodeType === 1 && (target.closest(relevant) ||
        (type === 'attributes' && (target.contains(composer) || (current && target.contains(current.target)) ||
          ((attributeName === 'aria-controls' || attributeName === 'aria-expanded') && composer.contains(target)))) ||
        (type === 'childList' && ([...addedNodes].some(carriesSurface) || [...removedNodes].some(carriesSurface)))))) schedule()
  })
  observer.observe(doc.body, { subtree: true, childList: true, attributes: true,
    attributeFilter: ['aria-expanded', 'aria-controls', 'aria-hidden', 'data-open', 'hidden', 'inert', 'role'] })
  sync()
  return () => { observer.disconnect(); if (frame) win.cancelAnimationFrame(frame) }
}
