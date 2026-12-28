/** lucide's single-file build, which has no types of its own: every icon by its export name. */
declare module "openui-icons/dist/cjs/lucide-react.js" {
  const icons: Record<string, import("react").ComponentType>;
  export = icons;
}
