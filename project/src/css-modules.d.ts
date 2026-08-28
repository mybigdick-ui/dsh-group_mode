/** Ambient declaration so `.module.css` imports typecheck without a CSS file. */
declare module '*.module.css' {
  const classes: { readonly [key: string]: string }
  export default classes
}
