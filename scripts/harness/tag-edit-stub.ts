// Harness stubs for the two modules the annotation code reaches outside
// its own tree. Tag editing and image persistence are checked in Obsidian.

export class TagInputSuggest {
    constructor(
        _app: unknown,
        _input: HTMLInputElement,
        _getSuggestions: () => string[],
        _getExcluded: () => string[],
        _add: (name: string) => void,
    ) {}

    close(): void {}
}

export class TagEditModal {
    constructor(
        _app: unknown,
        _options: unknown,
    ) {}

    open(): void {}
}
