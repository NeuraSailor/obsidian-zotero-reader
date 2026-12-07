// Resolution hook behind register-ts.mjs: a relative import that does not
// resolve as written is retried with a `.ts` extension.
export async function resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
        try {
            return await nextResolve(specifier, context);
        } catch (error) {
            if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
            return nextResolve(`${specifier}.ts`, context);
        }
    }
    return nextResolve(specifier, context);
}
