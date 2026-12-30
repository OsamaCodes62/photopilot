// mobile/src/app/TabNavigator.tsx
/* eslint-disable @typescript-eslint/no-require-imports -- lazy screens: `getComponent` + `require` is React Navigation's documented way to defer a route's module. */
import React from 'react';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { HomeScreen } from '../screens/HomeScreen';
import type { TabParamList } from './routes';
import { TabBar } from './TabBar';

const Tab = createBottomTabNavigator<TabParamList>();

export function TabNavigator() {
  return (
    // Home is the first frame, so it is imported; Projects and Profile load
    // when first opened (tabs are rendered lazily anyway).
    // `freezeOnBlur`: a tab you are not looking at keeps its last frame and
    // stops re-rendering on every store update (credits, profile, toasts)
    // until you come back to it.
    <Tab.Navigator screenOptions={{ headerShown: false, freezeOnBlur: true }} tabBar={(props) => <TabBar {...props} />}>
      <Tab.Screen name="Home" component={HomeScreen} options={{ title: 'Home' }} />
      <Tab.Screen name="Projects" getComponent={() => require('../screens/ProjectsScreen').ProjectsScreen} options={{ title: 'Projects' }} />
      <Tab.Screen name="Profile" getComponent={() => require('../screens/ProfileScreen').ProfileScreen} options={{ title: 'Profile' }} />
    </Tab.Navigator>
  );
}
