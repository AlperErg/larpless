/**
 * The LarpLess mark: the app icon's monitor (brand/larpless-icon.svg) in its resting
 * pose, the same drawing the launch cover ends on. Used where the app shows its own
 * name: the home page header and the top of the sidebar (#112).
 */
import { memo, useId } from 'react';
import Svg, { Defs, LinearGradient, Path, Stop } from 'react-native-svg';
import { brand } from '../theme';
import { GLANCE_DX, LOGO_BASE_DY, LOGO_SHINE, LOGO_VIEWBOX, mascotPath } from './BootScreen';

/** The resting face never changes, so the paths are built once. */
const BASE = mascotPath(GLANCE_DX, 0, LOGO_BASE_DY);
const BODY = mascotPath(GLANCE_DX, 0);

export const Logo = memo(function Logo({ size, testID }: { size: number; testID?: string }) {
  // One gradient id per instance, so two logos on screen never share a definition.
  const gradient = `fl-logo-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  return (
    <Svg testID={testID} width={size} height={size} viewBox={LOGO_VIEWBOX} accessibilityLabel="LarpLess">
      <Defs>
        <LinearGradient id={gradient} x1="0" y1="0" x2="0.3" y2="1">
          <Stop offset="0" stopColor={brand.bodyTop} />
          <Stop offset="1" stopColor={brand.bodyBottom} />
        </LinearGradient>
      </Defs>
      <Path d={BASE} fill={brand.base} />
      <Path d={BODY} fill={`url(#${gradient})`} />
      <Path d={LOGO_SHINE} fill="none" stroke={brand.shine} strokeOpacity={0.5} strokeWidth={38} strokeLinecap="round" />
    </Svg>
  );
});
