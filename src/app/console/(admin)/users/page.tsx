"use client";

import { useCrmRead } from "@/hooks/use-crm-read";
import ReadFailure from "@/components/ReadFailure";

import { useEffect, useState, useCallback } from "react";
import {
  Table, type TableColumnsType,
  Card,
  Tag,
  Button,
  Input,
  Space,
  App,
  Popconfirm,
  Row,
  Col,
  Drawer,
  Descriptions,
  Form,
  Modal,
  Select,
} from "antd";
import { SearchOutlined, EyeOutlined, PlusOutlined } from "@ant-design/icons";
import SalesMail from "./SalesMail";
import dayjs from "dayjs";

interface UserItem {
  id: string;
  username: string;
  email: string;
  nickname: string;
  phone: string;
  status: number;
  role: string;
  teamRole: "owner" | "admin" | "sales";
  departmentId: string | null;
  departmentName: string | null;
  managerId: string | null;
  managerName: string | null;
  lastLoginAt: string | null;
  createdAt: string;
}

interface DepartmentItem {
  id: string;
  name: string;
  parentId: string | null;
  managerId: string | null;
}

const teamRoleLabels: Record<UserItem["teamRole"], string> = {
  owner: "主账号",
  admin: "管理员",
  sales: "业务员",
};

const teamRoleColors: Record<UserItem["teamRole"], string> = {
  owner: "red",
  admin: "blue",
  sales: "green",
};

export default function UsersPage() {
  const [createForm] = Form.useForm();
  const { message } = App.useApp();
  const [users, setUsers] = useState<UserItem[]>([]);
  const [departments, setDepartments] = useState<DepartmentItem[]>([]);

  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [keyword, setKeyword] = useState("");
  const [detailUser, setDetailUser] = useState<UserItem | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);

  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
  });
  if (keyword) params.set("keyword", keyword);
  const applyList = useCallback((result: {list: UserItem[]; total: number}) => {
    setUsers(result.list);
    setTotal(result.total);

  }, []);
  const { loading, failed, refresh: fetchUsers } = useCrmRead(`/api/admin/users?${params}`, applyList);
  const search = () => {
    if (page !== 1) setPage(1);
    else void fetchUsers();
  };

  const fetchDepartments = useCallback(async () => {
    const res = await fetch("/api/admin/departments");
    const data = await res.json();
    if (data.code === 0) {
      setDepartments(data.data.list);
    }
  }, []);

  useEffect(() => {
    fetchDepartments();
  }, [fetchDepartments]);

  const toggleStatus = async (userId: string, currentStatus: number) => {
    const newStatus = currentStatus === 1 ? 0 : 1;
    const res = await fetch(`/api/admin/users/${userId}/status`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: newStatus }),
    });
    const data = await res.json();
    if (data.code === 0) {
      message.success(newStatus === 1 ? "已启用" : "已禁用");
      fetchUsers();
    } else {
      message.error(data.message);
    }
  };

  const createUser = async () => {
    try {
      const values = await createForm.validateFields();
      setCreating(true);
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const data = await res.json();
      if (data.code === 0) {
        message.success("用户创建成功");
        setCreateOpen(false);
        createForm.resetFields();
        setPage(1);
        fetchUsers();
      } else {
        message.error(data.message);
      }
    } finally {
      setCreating(false);
    }
  };

  const [mailUser,setMailUser]=useState<UserItem|null>(null);
  const columns: TableColumnsType<UserItem> = [
    { title: "用户名", dataIndex: "username" },
    { title: "邮箱", responsive: ["md"], dataIndex: "email" },
    { title: "昵称", responsive: ["md"], dataIndex: "nickname" },
    {
      title: "团队角色", responsive: ["md"],
      dataIndex: "teamRole",
      render: (teamRole: UserItem["teamRole"]) => (
        <Tag color={teamRoleColors[teamRole]}>
          {teamRoleLabels[teamRole]}
        </Tag>
      ),
    },
    {
      title: "部门", responsive: ["md"],
      dataIndex: "departmentName",
      render: (value: string | null) => value || "-",
    },
    {
      title: "直属上级", responsive: ["md"],
      dataIndex: "managerName",
      render: (value: string | null) => value || "-",
    },
    {
      title: "状态", responsive: ["md"],
      dataIndex: "status",
      render: (s: number) =>
        s === 1 ? (
          <Tag color="green">正常</Tag>
        ) : (
          <Tag color="red">已禁用</Tag>
        ),
    },
    {
      title: "最后登录", responsive: ["md"],
      dataIndex: "lastLoginAt",
      render: (t: string | null) =>
        t ? dayjs(t).format("YYYY-MM-DD HH:mm") : "从未登录",
    },
    {
      title: "注册时间", responsive: ["md"],
      dataIndex: "createdAt",
      render: (t: string) => dayjs(t).format("YYYY-MM-DD"),
    },
    {
      title: "操作",
      key: "action",
      render: (_: unknown, record: UserItem) => (
        <Space wrap size="small">
          <Button
            type="link"
            size="small"
            aria-label="查看用户详情" icon={<EyeOutlined />}
            onClick={() => {
              setDetailUser(record);
              setDrawerOpen(true);
            }}
          />
          <Button size="small" onClick={()=>setMailUser(record)}>业务邮箱</Button>
          <Popconfirm
            title={record.status === 1 ? "确定禁用该用户？" : "确定启用该用户？"}
            onConfirm={() => toggleStatus(record.id, record.status)}
          >
            <Button
              type="link"
              size="small"
              danger={record.status === 1}
            >
              {record.status === 1 ? "禁用" : "启用"}
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <div>
      <h2 className="text-xl font-semibold text-gray-800 mb-4">用户管理</h2>
      <Card className="mb-4">
        <Row gutter={[12, 12]}>
          <Col xs={24} sm={10}>
            <Input
              placeholder="搜索用户名/邮箱/昵称"
              prefix={<SearchOutlined />}
              value={keyword}
              onChange={(e) => { setKeyword(e.target.value); setPage(1); }}
              onPressEnter={search}
              allowClear
            />
          </Col>
          <Col>
            <Button type="primary" onClick={search}>
              搜索
            </Button>
          </Col>
          <Col flex="auto">
            <div className="flex justify-end">
              <Button
                type="primary"
                icon={<PlusOutlined />}
                onClick={() => setCreateOpen(true)}
              >
                创建用户
              </Button>
            </div>
          </Col>
        </Row>
      </Card>
      {failed ? <ReadFailure label="用户列表" retry={fetchUsers} /> : (
      <Card>
        <Table
          dataSource={users}
          columns={columns}
          rowKey="id"
          loading={loading}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            showTotal: (t) => `共 ${t} 条`,
            onChange: (p, ps) => {
              setPage(p);
              setPageSize(ps);
            },
          }}
        />
      </Card>
      )}

      {mailUser&&<SalesMail key={mailUser.id} user={mailUser} close={()=>setMailUser(null)}/>}
      <Drawer
        title="用户详情"
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        styles={{ wrapper: { width: 480 } }}
      >
        {detailUser && (
          <Descriptions column={1} size="small">
            <Descriptions.Item label="用户名">{detailUser.username}</Descriptions.Item>
            <Descriptions.Item label="邮箱">{detailUser.email}</Descriptions.Item>
            <Descriptions.Item label="昵称">{detailUser.nickname || "-"}</Descriptions.Item>
            <Descriptions.Item label="手机号">{detailUser.phone || "-"}</Descriptions.Item>
            <Descriptions.Item label="团队角色">
              <Tag color={teamRoleColors[detailUser.teamRole]}>
                {teamRoleLabels[detailUser.teamRole]}
              </Tag>
            </Descriptions.Item>
            <Descriptions.Item label="部门">
              {detailUser.departmentName || "-"}
            </Descriptions.Item>
            <Descriptions.Item label="直属上级">
              {detailUser.managerName || "-"}
            </Descriptions.Item>
            <Descriptions.Item label="状态">
              {detailUser.status === 1 ? <Tag color="green">正常</Tag> : <Tag color="red">已禁用</Tag>}
            </Descriptions.Item>
            <Descriptions.Item label="最后登录">
              {detailUser.lastLoginAt
                ? dayjs(detailUser.lastLoginAt).format("YYYY-MM-DD HH:mm:ss")
                : "从未登录"}
            </Descriptions.Item>
            <Descriptions.Item label="注册时间">
              {dayjs(detailUser.createdAt).format("YYYY-MM-DD HH:mm:ss")}
            </Descriptions.Item>
          </Descriptions>
        )}
      </Drawer>

      <Modal
        title="创建用户"
        open={createOpen}
        onCancel={() => {
          setCreateOpen(false);
          createForm.resetFields();
        }}
        onOk={createUser}
        confirmLoading={creating}
        destroyOnClose
      >
        <Form
          form={createForm}
          layout="vertical"
          initialValues={{ teamRole: "sales" }}
        >
          <Form.Item
            name="username"
            label="用户名"
            rules={[
              { required: true, message: "请输入用户名" },
              { min: 3, message: "用户名至少 3 个字符" },
            ]}
          >
            <Input placeholder="请输入用户名" />
          </Form.Item>
          <Form.Item
            name="email"
            label="邮箱"
            rules={[
              { required: true, message: "请输入邮箱" },
              { type: "email", message: "请输入有效邮箱" },
            ]}
          >
            <Input placeholder="请输入邮箱" />
          </Form.Item>
          <Form.Item
            name="nickname"
            label="昵称"
          >
            <Input placeholder="不填则默认使用用户名" />
          </Form.Item>
          <Form.Item
            name="phone"
            label="手机号"
          >
            <Input placeholder="可选" />
          </Form.Item>
          <Form.Item
            name="teamRole"
            label="团队角色"
            rules={[{ required: true, message: "请选择团队角色" }]}
          >
            <Select
              options={[
                { label: "业务员", value: "sales" },
                { label: "管理员", value: "admin" },
                { label: "主账号", value: "owner" },
              ]}
            />
          </Form.Item>
          <Form.Item name="departmentId" label="所属部门">
            <Select
              allowClear
              placeholder="请选择部门"
              options={departments.map((department) => ({
                label: department.name,
                value: department.id,
              }))}
            />
          </Form.Item>
          <Form.Item name="managerId" label="直属上级">
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="请选择直属上级"
              options={users.map((user) => ({
                label: user.nickname || user.username,
                value: user.id,
              }))}
            />
          </Form.Item>
          <Form.Item
            name="initialPassword"
            label="初始密码"
            rules={[
              { required: true, message: "请输入初始密码" },
              { min: 6, message: "密码至少 6 个字符" },
            ]}
          >
            <Input.Password placeholder="请输入初始密码" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
