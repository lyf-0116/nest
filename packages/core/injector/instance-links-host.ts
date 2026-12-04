import type { InjectionToken } from '@nestjs/common';
import { UnknownElementException } from '../errors/exceptions/unknown-element.exception.js';
import { NestContainer } from './container.js';
import { InstanceWrapper } from './instance-wrapper.js';
import { Module } from './module.js';
import { isFunction } from '@nestjs/common/internal';

type HostCollection = 'providers' | 'controllers' | 'injectables';

export interface InstanceLink<T = any> {
  token: InjectionToken;
  wrapperRef: InstanceWrapper<T>;
  collection: Map<any, InstanceWrapper>;
  moduleId: string;
}

export interface InstanceLinksHostOptions {
  moduleId?: string;
  each?: boolean;
  strict?: boolean;
}

export class InstanceLinksHost {
  private readonly instanceLinks = new Map<InjectionToken, InstanceLink[]>();

  constructor(private readonly container: NestContainer) {
    this.initialize();
  }

  get<T = any>(token: InjectionToken): InstanceLink<T>;
  get<T = any>(
    token: InjectionToken,
    options?: InstanceLinksHostOptions,
  ): InstanceLink<T> | Array<InstanceLink<T>>;
  get<T = any>(
    token: InjectionToken,
    options: InstanceLinksHostOptions = {},
  ): InstanceLink<T> | Array<InstanceLink<T>> {
    const instanceLinksForGivenToken = this.instanceLinks.get(token);

    if (!instanceLinksForGivenToken) {
      throw new UnknownElementException(this.getInstanceNameByToken(token));
    }

    if (options.each) {
      return instanceLinksForGivenToken;
    }

    return this.findInstanceLink(token, instanceLinksForGivenToken, options);
  }

  private findInstanceLink(
    token: InjectionToken,
    instanceLinks: InstanceLink[],
    options: InstanceLinksHostOptions,
  ): InstanceLink {
    // A module id means the lookup is made on behalf of a module, so it must
    // only consider providers that module can see unless explicitly told
    // otherwise (the legacy `strict: false` global lookup).
    const strict = options.strict ?? !!options.moduleId;
    const module = options.moduleId
      ? this.container.getModules().getById(options.moduleId)
      : undefined;

    if (module) {
      const candidates = this.findNearestInModuleGraph(
        token,
        instanceLinks,
        module,
      );
      if (candidates.length === 1) {
        return candidates[0];
      }
      if (candidates.length > 1) {
        if (strict) {
          throw this.createAmbiguousException(token, candidates, module);
        }
        return candidates[0];
      }
      if (strict) {
        throw this.createAmbiguousException(token, instanceLinks, module);
      }
    } else if (options.moduleId && strict) {
      throw new UnknownElementException(this.getInstanceNameByToken(token));
    }

    // Kept for `strict: false` callers that intentionally use `ModuleRef` as a
    // global locator. Their lookup is not tied to a module graph, so preserve
    // the historical last-registered selection.
    return instanceLinks[instanceLinks.length - 1];
  }

  /**
   * Walks the module graph breadth-first, so the first level with a match wins
   * (the provider closest to the inquirer). A provider imported from another
   * module is only visible when that module exports it, and a module is only
   * traversed when its importer re-exports it, just like constructor injection.
   */
  private findNearestInModuleGraph(
    token: InjectionToken,
    instanceLinks: InstanceLink[],
    inquirer: Module,
  ): InstanceLink[] {
    const linksByModuleId = new Map<string, InstanceLink>();
    for (const instanceLink of instanceLinks) {
      if (!linksByModuleId.has(instanceLink.moduleId)) {
        linksByModuleId.set(instanceLink.moduleId, instanceLink);
      }
    }

    // Providers of the inquirer module itself are always visible, whether
    // they are exported or not.
    const localLink = linksByModuleId.get(inquirer.id);
    if (localLink) {
      return [localLink];
    }

    const visited = new Set<string>([inquirer.id]);
    let currentLevel: Module[] = [inquirer];
    let depth = 0;

    while (currentLevel.length > 0) {
      const nextLevel: Module[] = [];
      const candidates: InstanceLink[] = [];

      for (const currentModule of currentLevel) {
        for (const importedModule of currentModule.imports) {
          if (!importedModule || visited.has(importedModule.id)) {
            continue;
          }
          // Only a directly imported module is visible without re-exporting;
          // deeper modules must be exported by the module that imports them.
          if (
            depth > 0 &&
            !currentModule.exports.has(importedModule.metatype)
          ) {
            continue;
          }
          visited.add(importedModule.id);

          const instanceLink = linksByModuleId.get(importedModule.id);
          if (instanceLink && importedModule.exports.has(token)) {
            candidates.push(instanceLink);
          }
          nextLevel.push(importedModule);
        }
      }

      if (candidates.length > 0) {
        return candidates;
      }
      currentLevel = nextLevel;
      depth++;
    }
    return [];
  }

  private createAmbiguousException(
    token: InjectionToken,
    candidates: InstanceLink[],
    inquirer: Module,
  ): UnknownElementException {
    const moduleNames = candidates
      .map(({ moduleId }) => this.container.getModules().getById(moduleId))
      .filter((module): module is Module => !!module)
      .map(module => module.name);
    const inquirerName = inquirer.name;
    const reason =
      moduleNames.length > 0
        ? `it is ambiguous because it is registered in multiple modules equally close to ${inquirerName} (${moduleNames.join(', ')})`
        : `it is ambiguous because it is registered outside of ${inquirerName} and no import path makes it visible`;
    return new UnknownElementException(
      this.getInstanceNameByToken(token),
      reason,
    );
  }

  private initialize() {
    const modules = this.container.getModules();
    modules.forEach(moduleRef => {
      const { providers, injectables, controllers } = moduleRef;
      providers.forEach((wrapper, token) =>
        this.addLink(wrapper, token, moduleRef, 'providers'),
      );
      injectables.forEach((wrapper, token) =>
        this.addLink(wrapper, token, moduleRef, 'injectables'),
      );
      controllers.forEach((wrapper, token) =>
        this.addLink(wrapper, token, moduleRef, 'controllers'),
      );
    });
  }

  private addLink(
    wrapper: InstanceWrapper,
    token: InjectionToken,
    moduleRef: Module,
    collectionName: HostCollection,
  ) {
    const instanceLink: InstanceLink = {
      moduleId: moduleRef.id,
      wrapperRef: wrapper,
      collection: moduleRef[collectionName],
      token,
    };
    const existingLinks = this.instanceLinks.get(token);
    if (!existingLinks) {
      this.instanceLinks.set(token, [instanceLink]);
    } else {
      existingLinks.push(instanceLink);
    }
  }

  private getInstanceNameByToken(token: InjectionToken): string {
    return isFunction(token) ? (token as Function)?.name : (token as string);
  }
}
