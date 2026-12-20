const ATMOSPHERE_WEBGPU_SUFFIX = '/@takram/three-atmosphere/build/webgpu.js';
const GEOSPATIAL_WEBGPU_SUFFIX = '/@takram/three-geospatial/build/webgpu.js';

const GEOSPATIAL_LAYOUT_NAME_RE =
  /if\s*\(\s*"layout"\s*in\s*s\s*&&\s*s\.layout\s+instanceof\s+([A-Za-z_$][\w$]*)\s*\)\s*\{\s*if\s*\(\s*s\.layout\.name\s*==\s*null\s*\)\s*throw\s+new\s+Error\("Struct name is required\."\);\s*return\s+s\.layout\.name;\s*\}/;

/**
 * Compatibility transform for `@takram/three-atmosphere@0.19.1/webgpu` and
 * `@takram/three-geospatial@0.9.1/webgpu` running against `three@0.187.0`, where
 * `tsl.struct()` returns a function proxy with `.isStructTypeNode` and `.name`
 * directly rather than `.layout`.
 */
const NODE_UTILS_ATMOS_RE =
  /import\s*\{\s*hash\s+as\s+([A-Za-z_$][\w$]*)\s*\}\s*from\s*"three\/src\/nodes\/core\/NodeUtils\.js";/;
const NODE_UTILS_GEO_RE =
  /import\s*\{\s*hash\s+as\s+([A-Za-z_$][\w$]*)\s*,\s*hashString\s+as\s+([A-Za-z_$][\w$]*)\s*\}\s*from\s*"three\/src\/nodes\/core\/NodeUtils\.js";/;

export function transformTakramWebgpuCompat(
  code: string,
  id: string,
): { code: string; map: null } | null {
  const normalizedId = (id.split('?')[0] ?? '').replaceAll('\\', '/');

  if (normalizedId.endsWith(ATMOSPHERE_WEBGPU_SUFFIX)) {
    let patched = code.replaceAll('.layout.name', '.name');
    patched = patched.replace(
      NODE_UTILS_ATMOS_RE,
      'import { NodeUtils as __takramNodeUtils } from "three/tsl"; const $1 = __takramNodeUtils.hash;',
    );
    const cubeMatch = /,\s*WebGLCubeRenderTarget\s+as\s+([A-Za-z_$][\w$]*)/.exec(patched);
    if (cubeMatch) {
      const alias = cubeMatch[1]!;
      patched = patched.replace(cubeMatch[0], '');
      patched = `import { CubeRenderTarget as ${alias} } from "three/webgpu";\n${patched}`;
    }
    patched = patched.replaceAll('Vs(o)', 'setTimeout(o, 0)');
    if (patched === code) return null;
    return {
      code: patched,
      map: null,
    };
  }

  if (normalizedId.endsWith(GEOSPATIAL_WEBGPU_SUFFIX)) {
    let patched = code;
    if (GEOSPATIAL_LAYOUT_NAME_RE.test(patched)) {
      patched = patched.replace(
        GEOSPATIAL_LAYOUT_NAME_RE,
        'if (s != null && (typeof s === "object" || typeof s === "function") && (s.isStructTypeNode === true || ("layout" in s && s.layout instanceof $1))) { const _structName = s.layout?.name ?? s.name; if (_structName == null) throw new Error("Struct name is required."); return _structName; }',
      );
    }
    patched = patched.replace(
      NODE_UTILS_GEO_RE,
      'import { NodeUtils as __takramNodeUtils } from "three/tsl"; const $1 = __takramNodeUtils.hash, $2 = __takramNodeUtils.hashString;',
    );
    if (patched === code) return null;
    return { code: patched, map: null };
  }

  return null;
}
