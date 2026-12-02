# 임무의 인원 (혼자·짝·분대) 나누기 (12-384 계획)

2026-12-03 사용자 결정 (권장안대로):

1. 임무 템플릿의 `buddy: true/false`를 `party: solo | pair | squad` 하나로 바꾼다
2. 기준: 위에서 내리는 작전(정찰·습격·증원·소탕·"지휘")은 분대, 바깥에서 구해 오기·수색은 짝, 거점 안 일·가까운 심부름은 혼자
3. 분대 임무: 주인공이 분대원이면 분대장(상관)과 같은 분대 동료가 동행으로 붙고 분대장이 이끈다. 주인공이 분대장이면 자기 분대가 붙고 주인공이 이끈다. 다쳤거나 다른 일을 맡았거나 거점에 없는 사람은 빠지고 결과 줄에 알린다. 짝 임무는 같은 분대 동료를 먼저 고른다
4. 임무가 아닌 따라나서기: 분대장을 붙일 때 분대원을 데려갈지 꼭 정하고, 혼자면 까닭 한 줄

## 지금 (바꾸기 전)

- 153개: 거점 안 91 (짝 4), 바깥 62 (짝 10, 혼자 52), 분대 0
- 2인 1조 10개가 오히려 작전(정찰·습격·뒤쫓기)이고, "구시가 상가 수색 지휘"·"동쪽 초소 증원" 같은 작전이 혼자였다

## 나눈 안 (바깥 62 + 거점 안 짝 4)

### 분대
| 임무 | 이름 | 까닭 |
|---|---|---|
| scout_north_overpass | 북쪽 고가도로 정찰 | 정찰 (지금 짝) |
| front_recon | 전선 정찰 | 정찰 (지금 짝) |
| supply_raid | 붉은연합 보급 털기 | 습격 (지금 짝) |
| b_joint_recon | 연합 정찰 지원 | 정찰 (지금 짝) |
| c_field_raid | 남쪽 텃밭 습격 | 습격 (지금 짝) |
| c_east_probe | 동쪽 초소 경계 재기 | 적 땅 정찰 (지금 짝) |
| c_deserter_hunt | 탈영병 뒤쫓기 | 뒤쫓기 (지금 짝) |
| es_toll_clear | 톨게이트 도적 떼 쫓기 | 소탕 |
| a_sl_east_reinforce | 동쪽 초소 증원 | 증원 |
| a_sl_find_straggler | 돌아오지 않은 짐꾼 찾기 | 수색대 출동 |
| b_sl_pump_scout | 정수장 펌프 정찰 | 정찰 |
| b_sl_joint_recon | 청솔형제단과 합동 정찰 | 정찰 |
| c_sl_runaway_hunt | 달아난 징집병 | 뒤쫓기 |
| c_sl_squad_quota | 사조 할당량 | "사조" 단위 털이 |

### 짝
| 임무 | 이름 |
|---|---|
| search_nearby_ruins | 인근 폐건물 수색 |
| hospital_supply_run | 옛 시립병원 약 찾기 |
| b_old_town_search | 구시가 땔감 수색 |
| bo_pump_parts | 정수장 펌프 부품 구하기 |
| c_quota_old_town | 구시가 할당량 털이 |
| c_riverside_fuel | 강변 공장 연료 털이 |
| d_oldtown_pharmacy | 구시가 약국 뒤지기 |
| d_hospital_pharmacy | 시립병원 지하 약제실 |
| d_riverside_wounded | 강변 부상자 수습 |
| e_scrap_salvage | 강변 공장 고철 줍기 |
| e_water_haul | 정수장 물 길어 나르기 |
| e_road_scout | 강변 길 살피기 (몰래) |
| es_plant_road_scout | 발전소 길 새로 그리기 |
| occ_carpenter_timber_run | 폐가에서 목재 뜯어 오기 |
| occ_mechanic_parts_run | 강변 공장 부품 뜯기 |
| occ_medic_pharmacy | 약 찾으러 나가기 |
| occ_scavenger_sweep | 무너진 건물 한 동 뒤지기 |
| occ_scavenger_medicine | 약 찾아오기 (지금 짝) |
| occ_scavenger_haul | 판자와 쇠붙이 건지기 |
| occ_scavenger_mark_route | 길 표시 다시 하기 |
| c_tower_watch · clear_overrun · y_shore_watch · y_supply_boat | 거점 안 짝 넷 (지금 그대로) |

### 혼자
| 임무 | 이름 |
|---|---|
| market_errand | 나루상단 장터 심부름 |
| a_of_east_inspection | 동쪽 초소 시찰 (간부) |
| co_east_readiness · co_camp_census | 붉은연합 간부의 점검·명단 대조 |
| eo_red_settlement · eo_tide_inspection | 나루상단 간부의 정산·검수 |
| e_debt_run | 장부의 빚 걷기 |
| es_red_warehouse_run | 붉은연합 물류창고 물 배달 |
| occ_cook_forage | 들풀과 버섯 캐기 |
| occ_trader_market_run · occ_trader_price_ears · occ_trader_credit_book | 상인 일 셋 |
| 거점 안 일 87개 | 그대로 |

### 애매했던 것 (2026-12-03 사용자가 모두 권장안으로 정함)
- **보초·지키기·경비는 짝**: guard_east_post, fields_watch, e_pump_watch, es_pump_night_guard, c_prison_guard, a_sl_fields_night, c_sl_overpass_hold
- **분대장이 받는 구해 오기·수색은 분대**: a_sl_old_town_sweep, b_sl_old_town_sweep, b_sl_hospital_fever, d_sl_pharmacy_alley, d_sl_hospital_shaft
- **호위·이송은 분대, 운반은 짝**: 분대 a_sl_water_escort, b_fields_escort, es_rest_stop_run, c_sl_prisoner_transfer / 짝 c_overpass_haul, c_sl_ammo_haul
- **그 밖 둘은 분대**: occ_medic_field(작전 따라가기), c_willow_shakedown(길목 통행세)

결과: 분대 25, 짝 33, 혼자 95. 구현 12-384
