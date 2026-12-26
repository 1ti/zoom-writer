/**
 * @format
 */
import {AppRegistry} from 'react-native';
import App from './src/App';
import {name as appName} from './app.json';
import {start} from './src/main';

AppRegistry.registerComponent(appName, () => App);
start();
