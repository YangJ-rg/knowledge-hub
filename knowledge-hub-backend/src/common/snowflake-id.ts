import SnowflakeId from 'snowflake-id'; // 雪花ID确保在多个服务器上时id是全局唯一的
import { resolveAppConfigFromEnv } from '../config/app.config';

const appConfig = resolveAppConfigFromEnv();

const snowflake = new SnowflakeId({
  mid: appConfig.snowflake.workerId,
  offset: appConfig.snowflake.offset,
});

/** 生成雪花 ID（string），对应 Java long / Postgres BIGINT */
export function nextSnowflakeId(): string {
  return snowflake.generate();
}
