import type { RouteLocationNormalized, Router } from 'vue-router'

export interface EventLinks {
  open: (eventId: string) => void
  leave: () => void
}

// The event a page is about: /events/:id and the pages below it
function eventInPath(route: RouteLocationNormalized): string | null {
  const isEventPage =
    route.name === 'event' || String(route.name).startsWith('event-')
  if (isEventPage && typeof route.params.id === 'string') {
    return route.params.id
  } else {
    return null
  }
}

export function installEventAddress(router: Router, links: EventLinks): void {
  router.afterEach((to, _from, failure) => {
    if (failure) return

    const eventId = eventInPath(to)
    if (eventId === null) {
      links.leave()
    } else {
      links.open(eventId)
    }
  })
}
