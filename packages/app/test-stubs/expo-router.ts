import type { ReactNode } from "react";

const RouterPassthrough = ({ children }: { children?: ReactNode }) => children;

export const Redirect = () => null;
export const Stack = Object.assign(RouterPassthrough, {
  Screen: () => null,
  Protected: RouterPassthrough,
});

export const router = {
  back: () => undefined,
  canGoBack: () => false,
  navigate: () => undefined,
  push: () => undefined,
  replace: () => undefined,
  setParams: () => undefined,
};

export const useGlobalSearchParams = () => ({});
export const useLocalSearchParams = () => ({});
export const usePathname = () => "/";
export const useRootNavigationState = () => ({ key: "root" });
export const useRouter = () => router;
