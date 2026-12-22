import { mount, type VueWrapper } from '@vue/test-utils'
import type { Component } from 'vue'
import type { RouteRecordNormalized } from 'vue-router'
import router from '@/router'

// For specs about every page. They mock vue-router and the API themselves,
// since a mock only works from the spec's own file.

// Every page the app routes to inside the signed-in layout
export const signedInPages = router
  .getRoutes()
  .filter((route) => route.components?.default && route.children.length === 0)
  .filter((route) =>
    router.resolve(route.path).matched.some((match) => match.meta.requiresAuth)
  )

export function daysFromNow(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
}

// What the router itself passes the page
function propsOf(route: RouteRecordNormalized): Record<string, unknown> {
  const props = route.props.default
  if (typeof props === 'object') {
    return props
  } else {
    return {}
  }
}

export async function mountPage(
  route: RouteRecordNormalized
): Promise<VueWrapper> {
  const load = route.components!.default as () => Promise<{
    default: Component
  }>
  return mount((await load()).default, {
    props: propsOf(route),
    attachTo: document.body,
    global: {
      stubs: { StaticMap: true, RouterLink: true, RouterView: true },
    },
  })
}
