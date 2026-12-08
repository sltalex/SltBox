// Fur shell masks and noise adapted from KuroCat 5.2.1 (see ../LICENSE).
export const plushVertexDeclarations = `
      #ifdef BOX_PLUSH_SHELL
        uniform float uShellFrac;
        varying float vFluffMask;
      #endif
`;

export const plushVertexOffset = `
        #ifdef BOX_PLUSH_SHELL
          float fluffMask;
          #ifdef CAT_BODY
            vec3 hp0 = vec3(rest.x / 0.62, (rest.y - 1.56) / 0.44, rest.z / 0.50);
            float hZone = smoothstep(1.22, 1.44, rest.y);
            float eyeClear = 1.0 - smoothstep(0.36, 0.78, length((hp0.xy - vec2(0.0, 0.06)) / vec2(0.88, 0.74)));
            float frontFace = smoothstep(0.08, 0.52, hp0.z);
            float cheekBoost = (1.0 - smoothstep(0.15, 0.65, abs(hp0.y + 0.24))) * smoothstep(0.55, 0.92, abs(hp0.x)) * hZone;
            float bellyBoost = (1.0 - hZone) * smoothstep(0.04, 0.22, rest.y) * 1.18;
            fluffMask = mix(1.0 + bellyBoost * 0.25, 0.92 + cheekBoost * 0.42, hZone);
            fluffMask *= (1.0 - eyeClear * frontFace * hZone * 0.94);
            fluffMask *= smoothstep(0.01, 0.09, rest.y);
          #else
            float innerClear = (1.0 - smoothstep(0.05, 0.14, abs(rest.x))) * smoothstep(0.04, 0.10, rest.y) * smoothstep(0.0, 0.05, rest.z);
            fluffMask = 0.65 * (1.0 - innerClear * 0.85) * smoothstep(-0.04, 0.06, rest.y);
          #endif
          vFluffMask = fluffMask;
          localPos += normalize(localNrm) * (0.044 * uShellFrac * fluffMask);
        #endif
`;

export const plushFragmentDeclarations = `
      uniform float uBoxPlush;
      #ifdef BOX_PLUSH_SHELL
        uniform float uShellFrac;
        varying float vFluffMask;
      #endif

      float plushHash(vec3 p) {
        p = fract(p * vec3(443.897, 441.423, 437.195));
        p += dot(p, p.yzx + 19.19);
        return fract((p.x + p.y) * p.z);
      }
      float plushNoise(vec3 p) {
        vec3 i = floor(p);
        vec3 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float nx00 = mix(plushHash(i), plushHash(i + vec3(1, 0, 0)), f.x);
        float nx10 = mix(plushHash(i + vec3(0, 1, 0)), plushHash(i + vec3(1, 1, 0)), f.x);
        float nx01 = mix(plushHash(i + vec3(0, 0, 1)), plushHash(i + vec3(1, 0, 1)), f.x);
        float nx11 = mix(plushHash(i + vec3(0, 1, 1)), plushHash(i + vec3(1, 1, 1)), f.x);
        return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
      }
`;

export const plushFragmentColor = `
        #ifdef BOX_PLUSH_SHELL
          if (vFluffMask < 0.04) discard;
          vec3 sampleP = p + vec3(0.0, uShellFrac * 0.022, 0.0);
          float clump = plushNoise(sampleP * vec3(16.0, 8.5, 16.0));
          float strand = plushNoise(sampleP * vec3(34.0, 22.0, 34.0));
          float cutoff = mix(0.28, 0.64, uShellFrac);
          float alpha = smoothstep(cutoff - 0.14, cutoff + 0.16, clump * 0.58 + strand * 0.42);
          alpha *= mix(0.56, 0.24, uShellFrac) * clamp(vFluffMask, 0.0, 1.0);
          alpha = clamp(alpha * mix(0.62, 1.32, pow(1.0 - ndv, 1.15)), 0.0, 0.78);
          if (alpha < 0.02) discard;
          col = col * mix(0.92, 1.24, uShellFrac) + vec3(0.018, 0.021, 0.026) * uShellFrac * (1.0 - ndv);
          gl_FragColor = vec4(col, alpha);
        #else
          if (uBoxPlush > 0.5) {
            float clump = plushNoise(p * vec3(16.0, 8.5, 16.0));
            float strand = plushNoise(p * 32.0);
            col *= 1.0 + (clump * 0.65 + strand * 0.35 - 0.5) * 0.26;
            col += vec3(0.025, 0.029, 0.035) * pow(1.0 - ndv, 2.15) * (0.72 + 0.28 * strand);
          }
          gl_FragColor = vec4(col, 1.0);
        #endif
`;
